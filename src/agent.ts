import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ResponseCache } from "./cache.js";
import { CoinGeckoClient, CoinGeckoHttpError } from "./coingecko.js";
import { formatMarkdown } from "./format.js";
import { CallLedger, citeIds, formatCite } from "./ledger.js";
import { isValidSolanaAddress, SolanaRpcClient } from "./solana-rpc.js";
import type {
  BriefingReport,
  CitedBullet,
  GlobalMarketSummary,
  Holding,
  MarketMovers,
  MatchedHeadline,
  PortfolioSeries,
  PriceSinceHeadline,
  SolanaRpcVerification,
  SolanaTrendingPool,
  TokenSafetyInfo,
  TrendingSummary,
  WalletPnlSummary,
} from "./types.js";
import { verifyBriefingGrounding } from "./verify-grounding.js";

const NATIVE_SOL_PSEUDO_MINT = "11111111111111111111111111111111";
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

function round(v: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function n(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
}

function fmtUsdCompact(v: number): string {
  const abs = Math.abs(v);
  const s =
    abs >= 1e12
      ? `${(abs / 1e12).toFixed(2)}T`
      : abs >= 1e9
        ? `${(abs / 1e9).toFixed(2)}B`
        : abs >= 1e6
          ? `${(abs / 1e6).toFixed(2)}M`
          : abs >= 1e3
            ? `${(abs / 1e3).toFixed(1)}K`
            : abs >= 1
              ? abs.toFixed(2)
              : abs.toPrecision(3);
  return `${v < 0 ? "-$" : "$"}${s}`;
}

function fmtPct(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function fmtPrice(v: number): string {
  if (v >= 1) {
    return "$" + v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return "$" + v.toPrecision(4);
}

export interface RunBriefingOptions {
  walletAddress: string;
  coingeckoApiKey?: string;
  solanaRpcUrl: string;
  cacheDir?: string;
  runsDir?: string;
  cacheTtlSeconds?: number;
  bypassCache?: boolean;
}

export async function runBriefing(
  options: RunBriefingOptions
): Promise<BriefingReport> {
  const tStart = Date.now();
  const walletAddress = options.walletAddress.trim();
  if (!isValidSolanaAddress(walletAddress)) {
    throw new Error(`Invalid Solana wallet address (expected base58): ${walletAddress}`);
  }

  const cacheDir = options.cacheDir ?? path.resolve("data/cache");
  const runsDir = options.runsDir ?? path.resolve("data/runs");
  const cache = new ResponseCache(cacheDir, options.cacheTtlSeconds ?? 120);
  const ledger = new CallLedger();
  const cg = new CoinGeckoClient({
    apiKey: options.coingeckoApiKey,
    ledger,
    cache,
    bypassCache: options.bypassCache,
  });
  const rpc = new SolanaRpcClient({
    rpcUrl: options.solanaRpcUrl,
    ledger,
    cache,
    bypassCache: options.bypassCache,
  });

  // 1. Live Solana Mainnet RPC verification + CoinGecko wallet holdings (parallel)
  const [slotRes, solBalRes, splRes, token2022Res] = await Promise.all([
    rpc.getSlot(),
    rpc.getBalanceSol(walletAddress),
    rpc.getTokenAccounts(walletAddress, "spl-token").catch((err) => {
      // Fallback if public RPC restricts large getTokenAccountsByOwner
      const rec = ledger.record({
        source: "solana-rpc",
        method: "POST",
        endpoint: "getTokenAccountsByOwner",
        params: { program: "spl-token" },
        status: 503,
        latencyMs: 0,
        cached: false,
        xrayGroup: "solana",
        summary: `SPL token account query fallback: ${String(err).slice(0, 80)}`,
        rawTrimmed: { warning: String(err) },
      });
      return { callId: rec.id, totalAccounts: 0, nonZeroTokens: [] };
    }),
    rpc.getTokenAccounts(walletAddress, "token-2022").catch((err) => {
      const rec = ledger.record({
        source: "solana-rpc",
        method: "POST",
        endpoint: "getTokenAccountsByOwner",
        params: { program: "token-2022" },
        status: 503,
        latencyMs: 0,
        cached: false,
        xrayGroup: "solana",
        summary: `Token-2022 account query fallback: ${String(err).slice(0, 80)}`,
        rawTrimmed: { warning: String(err) },
      });
      return { callId: rec.id, totalAccounts: 0, nonZeroTokens: [] };
    }),
  ]);

  // 2. Fetch holdings via CoinGecko Pro wallet balances (or fallback via RPC + free onchain price)
  let holdings: Holding[] = [];
  let unlistedOrUnpricedCount = 0;

  try {
    const balRes = await cg.getWalletBalances(walletAddress);
    const rawBalances = balRes.data.data?.attributes?.balances ?? [];
    const listed = rawBalances.filter(
      (b) => b.coingecko_coin_id && n(b.value_usd) !== null && (n(b.value_usd) ?? 0) >= 1
    );
    unlistedOrUnpricedCount = rawBalances.length - listed.length;

    const mapped = listed
      .map((b) => {
        const amount =
          n(b.balance) ??
          (n(b.balance_raw) ?? 0) / 10 ** (b.decimals ?? 0);
        const priceUsd = n(b.price_usd) ?? 0;
        const valueUsd = round(n(b.value_usd) ?? 0, 2);
        return {
          symbol: String(b.symbol ?? "").toUpperCase(),
          name: b.name ?? String(b.symbol ?? ""),
          coinId: b.coingecko_coin_id as string,
          mint: b.address ?? "",
          tokenType: b.token_type ?? "spl",
          amount: round(amount, 4),
          priceUsd,
          valueUsd,
          change24hPct:
            n(b.h24_price_change_percentage) !== null
              ? round(n(b.h24_price_change_percentage) as number, 2)
              : null,
          weightPct: 0,
          refs: {
            amount: balRes.callId,
            price: balRes.callId,
            value: balRes.callId,
            change24h: balRes.callId,
          },
        };
      })
      .sort((a, b) => b.valueUsd - a.valueUsd);

    const total = mapped.reduce((s, h) => s + h.valueUsd, 0);
    holdings = mapped.slice(0, 25).map((h) => ({
      ...h,
      weightPct: total > 0 ? round((h.valueUsd / total) * 100, 2) : 0,
    }));
  } catch (err) {
    if (!(err instanceof CoinGeckoHttpError) || (err.status !== 401 && err.status !== 403)) {
      throw err;
    }
    // Free Public API Fallback: derive holdings from Solana RPC balances + CoinGecko free onchain/simple prices
    const rpcTokens = [...splRes.nonZeroTokens, ...token2022Res.nonZeroTokens].slice(0, 25);
    const rpcMints = rpcTokens.map((t) => t.mint);
    const [solSimple, simpleTokRes] = await Promise.all([
      cg.getSimplePrices(["solana"]),
      rpcMints.length > 0
        ? cg.getSimpleTokenPrices(rpcMints).catch(() => null)
        : Promise.resolve(null),
    ]);

    const solPrice = solSimple.data.solana?.usd ?? 0;
    const solChg = solSimple.data.solana?.usd_24h_change ?? null;
    const fallbackRows: Holding[] = [];

    if (solBalRes.sol > 0 && solPrice > 0) {
      fallbackRows.push({
        symbol: "SOL",
        name: "Solana",
        coinId: "solana",
        mint: NATIVE_SOL_PSEUDO_MINT,
        tokenType: "native",
        amount: round(solBalRes.sol, 4),
        priceUsd: solPrice,
        valueUsd: round(solBalRes.sol * solPrice, 2),
        change24hPct: solChg !== null ? round(solChg, 2) : null,
        weightPct: 0,
        refs: {
          amount: solBalRes.callId,
          price: solSimple.callId,
          value: solSimple.callId,
          change24h: solSimple.callId,
        },
      });
    }

    if (simpleTokRes) {
      for (const tok of rpcTokens) {
        const entry = simpleTokRes.data[tok.mint];
        const p = n(entry?.usd);
        if (p === null || p <= 0) {
          unlistedOrUnpricedCount++;
          continue;
        }
        const val = round(tok.amountUi * p, 2);
        if (val < 1) continue;
        fallbackRows.push({
          symbol: tok.mint.slice(0, 6).toUpperCase(),
          name: `SPL ${tok.mint.slice(0, 6)}...`,
          coinId: "",
          mint: tok.mint,
          tokenType: tok.program,
          amount: round(tok.amountUi, 4),
          priceUsd: p,
          valueUsd: val,
          change24hPct:
            n(entry?.usd_24h_change) !== null
              ? round(n(entry?.usd_24h_change) as number, 2)
              : null,
          weightPct: 0,
          refs: {
            amount: tok.program === "spl-token" ? splRes.callId : token2022Res.callId,
            price: simpleTokRes.callId,
            value: simpleTokRes.callId,
            change24h: simpleTokRes.callId,
          },
        });
      }
      for (const row of fallbackRows.filter((r) => r.mint !== NATIVE_SOL_PSEUDO_MINT).slice(0, 4)) {
        try {
          const info = await cg.getTokenWithTopPools(row.mint);
          const attr = info.data.data?.attributes;
          if (attr?.symbol) row.symbol = attr.symbol.toUpperCase();
          if (attr?.name) row.name = attr.name;
          if (attr?.coingecko_coin_id) row.coinId = attr.coingecko_coin_id;
        } catch {
          // ignore if onchain token metadata requires key
        }
      }
    }

    fallbackRows.sort((a, b) => b.valueUsd - a.valueUsd);
    const totalFallback = fallbackRows.reduce((s, r) => s + r.valueUsd, 0);
    holdings = fallbackRows.slice(0, 25).map((h) => ({
      ...h,
      weightPct: totalFallback > 0 ? round((h.valueUsd / totalFallback) * 100, 2) : 0,
    }));
  }

  const totalValueUsd = round(holdings.reduce((s, h) => s + h.valueUsd, 0), 2);
  const solHolding = holdings.find(
    (h) => h.coinId === "solana" || h.mint === NATIVE_SOL_PSEUDO_MINT
  );
  const solBalanceDiffPct =
    solHolding && solBalRes.sol > 0
      ? round(
          (Math.abs(solHolding.amount - solBalRes.sol) / solBalRes.sol) * 100,
          2
        )
      : null;

  const allRpcTokens = [...splRes.nonZeroTokens, ...token2022Res.nonZeroTokens].sort(
    (a, b) => b.amountUi - a.amountUi
  );

  const solanaRpc: SolanaRpcVerification = {
    rpcUrl: options.solanaRpcUrl,
    walletAddress,
    slot: slotRes.slot,
    nativeSolBalance: round(solBalRes.sol, 4),
    splTokenAccountsCount: splRes.totalAccounts,
    token2022AccountsCount: token2022Res.totalAccounts,
    totalActiveTokenAccounts: allRpcTokens.length,
    topRpcTokens: allRpcTokens.slice(0, 8),
    solBalanceDiffPct,
    callIds: {
      slot: slotRes.callId,
      balance: solBalRes.callId,
      splTokens: splRes.callId,
      token2022: token2022Res.callId,
    },
  };

  // 3. Global market, trending, top movers, Solana trending DEX pools, wallet PnL
  const [globalRes, trendingRes, poolsRes] = await Promise.all([
    cg.getGlobal(),
    cg.getTrending(),
    cg.getSolanaTrendingPools().catch(() => null),
  ]);

  const gd = globalRes.data.data ?? {};
  const globalMarket: GlobalMarketSummary = {
    totalMarketCapUsd: Math.round(gd.total_market_cap?.usd ?? 0),
    totalVolume24hUsd: Math.round(gd.total_volume?.usd ?? 0),
    marketCapChange24hPct: round(gd.market_cap_change_percentage_24h_usd ?? 0, 2),
    dominance: Object.entries(gd.market_cap_percentage ?? {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([sym, pct]) => ({ symbol: sym.toUpperCase(), pct: round(pct, 2) })),
    activeCryptocurrencies: gd.active_cryptocurrencies ?? null,
    updatedAt: gd.updated_at ? new Date(gd.updated_at * 1000).toISOString() : null,
    callId: globalRes.callId,
  };

  const heldCoinIdSet = new Set(holdings.map((h) => h.coinId).filter(Boolean));
  const trending: TrendingSummary = {
    coins: (trendingRes.data.coins ?? []).slice(0, 10).map((c) => ({
      id: c.item?.id ?? "",
      symbol: String(c.item?.symbol ?? "").toUpperCase(),
      name: c.item?.name ?? "",
      marketCapRank: c.item?.market_cap_rank ?? null,
      priceUsd: n(c.item?.data?.price),
      change24hPct:
        n(c.item?.data?.price_change_percentage_24h?.usd) !== null
          ? round(n(c.item?.data?.price_change_percentage_24h?.usd) as number, 2)
          : null,
      heldByWallet: Boolean(c.item?.id && heldCoinIdSet.has(c.item.id)),
    })),
    callId: trendingRes.callId,
  };

  const solanaTrendingPools: SolanaTrendingPool[] = (poolsRes?.data.data ?? [])
    .slice(0, 8)
    .map((p) => {
      const poolName = p.attributes?.name ?? "Unknown Pool";
      const [base = "", quote = ""] = poolName.split("/").map((s) => s.trim());
      return {
        name: poolName,
        address: p.attributes?.address ?? "",
        dex: p.relationships?.dex?.data?.id ?? "solana-dex",
        baseTokenSymbol: base,
        quoteTokenSymbol: quote,
        priceUsd: n(p.attributes?.base_token_price_usd),
        priceChange24hPct:
          n(p.attributes?.price_change_percentage?.h24) !== null
            ? round(n(p.attributes?.price_change_percentage?.h24) as number, 2)
            : null,
        volume24hUsd: n(p.attributes?.volume_usd?.h24),
        reserveUsd: n(p.attributes?.reserve_in_usd),
        callId: poolsRes?.callId ?? "",
      };
    });

  let movers: MarketMovers = {
    duration: "24h",
    available: false,
    topGainers: [],
    topLosers: [],
    callId: null,
  };
  try {
    const movRes = await cg.getTopMovers("24h");
    movers = {
      duration: "24h",
      available: true,
      topGainers: (movRes.data.top_gainers ?? []).slice(0, 6).map((x) => ({
        id: x.id ?? "",
        symbol: String(x.symbol ?? "").toUpperCase(),
        name: x.name ?? "",
        marketCapRank: x.market_cap_rank ?? null,
        priceUsd: n(x.usd),
        changePct: n(x.usd_24h_change) !== null ? round(n(x.usd_24h_change) as number, 2) : null,
        heldByWallet: Boolean(x.id && heldCoinIdSet.has(x.id)),
      })),
      topLosers: (movRes.data.top_losers ?? []).slice(0, 6).map((x) => ({
        id: x.id ?? "",
        symbol: String(x.symbol ?? "").toUpperCase(),
        name: x.name ?? "",
        marketCapRank: x.market_cap_rank ?? null,
        priceUsd: n(x.usd),
        changePct: n(x.usd_24h_change) !== null ? round(n(x.usd_24h_change) as number, 2) : null,
        heldByWallet: Boolean(x.id && heldCoinIdSet.has(x.id)),
      })),
      callId: movRes.callId,
    };
  } catch (err) {
    if (err instanceof CoinGeckoHttpError && err.status >= 400 && err.status < 500) {
      movers.note = `Top gainers/losers unavailable on current API plan (HTTP ${err.status}, ${err.callId}).`;
      movers.callId = err.callId;
    } else {
      throw err;
    }
  }

  let walletPnl: WalletPnlSummary = {
    available: false,
    totalRealizedPnlUsd: null,
    totalUnrealizedPnlUsd: null,
    tokensTraded: null,
    topTokens: [],
    callId: null,
  };
  try {
    const pnlRes = await cg.getWalletPnl(walletAddress);
    const pa = pnlRes.data.data?.attributes ?? {};
    walletPnl = {
      available: true,
      totalRealizedPnlUsd:
        n(pa.total_realized_pnl_usd) !== null
          ? round(n(pa.total_realized_pnl_usd) as number, 2)
          : null,
      totalUnrealizedPnlUsd:
        n(pa.total_unrealized_pnl_usd) !== null
          ? round(n(pa.total_unrealized_pnl_usd) as number, 2)
          : null,
      tokensTraded: pa.total_tokens ?? null,
      topTokens: (pa.token_stats ?? []).slice(0, 8).map((t) => ({
        symbol: String(t.symbol ?? "").toUpperCase(),
        address: t.address ?? "",
        realizedPnlUsd:
          n(t.realized_pnl_usd) !== null ? round(n(t.realized_pnl_usd) as number, 2) : null,
        unrealizedPnlUsd:
          n(t.unrealized_pnl_usd) !== null ? round(n(t.unrealized_pnl_usd) as number, 2) : null,
        buys: t.total_buy_count ?? 0,
        sells: t.total_sell_count ?? 0,
      })),
      callId: pnlRes.callId,
    };
  } catch (err) {
    if (err instanceof CoinGeckoHttpError && err.status >= 400 && err.status < 500) {
      walletPnl.note = `Wallet PnL unavailable on current API plan (HTTP ${err.status}, ${err.callId}).`;
      walletPnl.callId = err.callId;
    } else {
      throw err;
    }
  }

  // 4. 24h portfolio history across top 6 listed holdings
  const topHistoryHoldings = holdings.filter((h) => Boolean(h.coinId)).slice(0, 6);
  const seriesByCoin: Record<string, Array<[number, number]>> = {};
  const historyCallIds: Record<string, string> = {};

  for (const h of topHistoryHoldings) {
    try {
      const ph = await cg.getPriceHistory(h.coinId, 1);
      const pts = ph.data.prices ?? [];
      if (pts.length > 1) {
        seriesByCoin[h.coinId] = pts;
        historyCallIds[h.coinId] = ph.callId;
      }
    } catch {
      // Non-fatal if one coin lacks 24h chart
    }
  }

  let portfolioSeries: PortfolioSeries | null = null;
  const coveredHoldings = topHistoryHoldings.filter(
    (h) => (seriesByCoin[h.coinId]?.length ?? 0) > 1
  );
  if (coveredHoldings.length > 0) {
    const baseSeries = seriesByCoin[coveredHoldings[0].coinId];
    const step = Math.max(1, Math.floor(baseSeries.length / 40));
    const sampledBase = baseSeries.filter((_, idx) => idx % step === 0 || idx === baseSeries.length - 1);

    const nearPrice = (pts: Array<[number, number]>, targetTs: number): number => {
      let best = pts[0];
      let bestDist = Math.abs(best[0] - targetTs);
      for (const p of pts) {
        const d = Math.abs(p[0] - targetTs);
        if (d < bestDist) {
          best = p;
          bestDist = d;
        }
      }
      return best[1];
    };

    const reconstructed: Array<[number, number]> = sampledBase.map(([ts]) => {
      const val = coveredHoldings.reduce(
        (sum, h) => sum + h.amount * nearPrice(seriesByCoin[h.coinId], ts),
        0
      );
      return [ts, round(val, 2)];
    });

    const startUsd = reconstructed[0][1];
    const endUsd = reconstructed[reconstructed.length - 1][1];
    const coveredUsd = coveredHoldings.reduce((s, h) => s + h.valueUsd, 0);
    portfolioSeries = {
      startUsd,
      endUsd,
      changePct: startUsd > 0 ? round(((endUsd - startUsd) / startUsd) * 100, 2) : 0,
      coveragePct: totalValueUsd > 0 ? round((coveredUsd / totalValueUsd) * 100, 1) : 0,
      coveredCoins: coveredHoldings.map((h) => h.symbol),
      series: reconstructed,
      callIds: citeIds([
        ...coveredHoldings.map((h) => historyCallIds[h.coinId]),
        ...coveredHoldings.map((h) => h.refs.amount),
      ]),
    };
  }

  const portfolioVsMarketAlphaPct =
    portfolioSeries !== null
      ? round(portfolioSeries.changePct - globalMarket.marketCapChange24hPct, 2)
      : null;

  // 5. Solana Onchain Safety & Top DEX Liquidity audit for top 4 non-SOL SPL tokens
  const splTargets = holdings
    .filter((h) => h.mint && h.mint !== NATIVE_SOL_PSEUDO_MINT)
    .slice(0, 4);

  const tokenSafety: TokenSafetyInfo[] = [];
  for (const h of splTargets) {
    let infoCallId: string | null = null;
    let poolsCallId: string | null = null;
    let gtScore: number | null = null;
    let mintAuth: string | null = null;
    let freezeAuth: string | null = null;
    let holdersCount: number | null = null;
    let top10Pct: number | null = null;
    let topPoolName: string | null = null;
    let topPoolDex: string | null = null;
    let topPoolAddr: string | null = null;
    let topPoolLiq: number | null = null;
    let topPoolVol: number | null = null;

    try {
      const infoRes = await cg.getTokenInfo(h.mint);
      infoCallId = infoRes.callId;
      const a = infoRes.data.data?.attributes;
      gtScore = n(a?.gt_score);
      mintAuth = a?.mint_authority ?? null;
      freezeAuth = a?.freeze_authority ?? null;
      holdersCount = n(a?.holders?.count);
      top10Pct = n(a?.holders?.distribution_percentage?.top_10);
    } catch {
      // Non-fatal
    }

    try {
      const pRes = await cg.getTokenWithTopPools(h.mint);
      poolsCallId = pRes.callId;
      const topPool = (pRes.data.included ?? []).find((x) => x.type === "pool");
      if (topPool) {
        topPoolName = topPool.attributes?.name ?? null;
        topPoolAddr = topPool.attributes?.address ?? null;
        topPoolDex = topPool.relationships?.dex?.data?.id ?? null;
        topPoolLiq = n(topPool.attributes?.reserve_in_usd);
        topPoolVol = n(topPool.attributes?.volume_usd?.h24);
      }
    } catch {
      // Non-fatal
    }

    const isAuthorityActive = (v: string | null): boolean => {
      if (!v) return false;
      const norm = v.trim().toLowerCase();
      return norm !== "" && norm !== "no" && norm !== "none" && norm !== "false" && norm !== "null";
    };
    const flags: string[] = [];
    if (isAuthorityActive(mintAuth)) flags.push("Mint authority active");
    if (isAuthorityActive(freezeAuth)) flags.push("Freeze authority active");
    if (topPoolLiq !== null && topPoolLiq < 50_000) flags.push("Thin DEX liquidity (<$50K)");
    if (top10Pct !== null && top10Pct > 60) flags.push("High top-10 concentration (>60%)");
    if (flags.length === 0) flags.push("No authority flags");

    tokenSafety.push({
      mint: h.mint,
      symbol: h.symbol,
      name: h.name,
      gtScore: gtScore !== null ? round(gtScore, 1) : null,
      mintAuthority: mintAuth,
      freezeAuthority: freezeAuth,
      holdersCount,
      top10HoldersPct: top10Pct !== null ? round(top10Pct, 1) : null,
      topPoolName,
      topPoolDex,
      topPoolAddress: topPoolAddr,
      topPoolLiquidityUsd: topPoolLiq !== null ? round(topPoolLiq, 0) : null,
      topPoolVolume24hUsd: topPoolVol !== null ? round(topPoolVol, 0) : null,
      agentRiskFlags: flags,
      callIds: { tokenInfo: infoCallId, topPools: poolsCallId },
    });
  }

  // 6. CoinGecko News & Insights linked to wallet holdings + price move since each headline
  type RawFeedItem = {
    kind: "news" | "insight";
    title: string;
    description?: string;
    source: string;
    postedAt: string;
    url: string;
    relatedCoinIds: string[];
    callId: string;
  };

  const feedItems: RawFeedItem[] = [];
  let insightsAvailable = false;

  for (let page = 1; page <= 3; page++) {
    try {
      const newsRes = await cg.getNews(page, "");
      for (const item of newsRes.data ?? []) {
        if (!item.title || !item.posted_at) continue;
        feedItems.push({
          kind: "news",
          title: item.title,
          source: item.source_name ?? "CoinGecko News",
          postedAt: item.posted_at,
          url: item.url ?? `news://${encodeURIComponent(item.title)}`,
          relatedCoinIds: item.related_coin_ids ?? [],
          callId: newsRes.callId,
        });
      }
    } catch (err) {
      if (err instanceof CoinGeckoHttpError && err.status >= 400 && err.status < 500) {
        break;
      }
      throw err;
    }
  }

  for (let page = 1; page <= 2; page++) {
    try {
      const insRes = await cg.getInsights(page, "");
      insightsAvailable = true;
      for (const item of insRes.data ?? []) {
        if (!item.title || !item.posted_at) continue;
        feedItems.push({
          kind: "insight",
          title: item.title,
          description: item.description,
          source: "CoinGecko Insight",
          postedAt: item.posted_at,
          url: item.url ?? `insight://${encodeURIComponent(item.title)}`,
          relatedCoinIds: item.related_coin_ids ?? [],
          callId: insRes.callId,
        });
      }
    } catch (err) {
      if (err instanceof CoinGeckoHttpError && err.status >= 400 && err.status < 500) {
        break;
      }
      throw err;
    }
  }

  const holdingByCoinId = new Map<string, Holding>();
  for (const h of holdings) {
    if (h.coinId) holdingByCoinId.set(h.coinId, h);
  }

  const cutoffMs = Date.now() - 72 * 3600 * 1000;
  const dedupeFeed = (list: RawFeedItem[]): RawFeedItem[] => {
    const seen = new Set<string>();
    const out: RawFeedItem[] = [];
    for (const item of list) {
      const key = `${item.url}|${item.title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  };

  let uniqueFeed = dedupeFeed(feedItems);
  const findMatches = (list: RawFeedItem[]) =>
    list
      .filter((item) => Date.parse(item.postedAt) >= cutoffMs)
      .map((item) => {
        const matched = item.relatedCoinIds
          .filter((id) => holdingByCoinId.has(id))
          .map((id) => holdingByCoinId.get(id) as Holding);
        return { item, matched };
      })
      .filter((x) => x.matched.length > 0);

  let matchedCandidates = findMatches(uniqueFeed);
  const matchedCoinIds = new Set(
    matchedCandidates.flatMap((m) => m.matched.map((h) => h.coinId))
  );

  // Coin-specific /news?coin_id= for top 3 largest holdings not yet matched
  const topUnmatched = holdings
    .filter((h) => h.coinId && !matchedCoinIds.has(h.coinId))
    .slice(0, 3);

  for (const h of topUnmatched) {
    try {
      const coinNews = await cg.getNews(1, h.coinId);
      for (const item of coinNews.data ?? []) {
        if (!item.title || !item.posted_at) continue;
        const related = new Set(item.related_coin_ids ?? []);
        related.add(h.coinId);
        feedItems.push({
          kind: "news",
          title: item.title,
          source: item.source_name ?? "CoinGecko News",
          postedAt: item.posted_at,
          url: item.url ?? `news://${encodeURIComponent(item.title)}`,
          relatedCoinIds: [...related],
          callId: coinNews.callId,
        });
      }
    } catch (err) {
      if (err instanceof CoinGeckoHttpError && err.status >= 400 && err.status < 500) {
        break;
      }
      throw err;
    }
  }

  uniqueFeed = dedupeFeed(feedItems);
  matchedCandidates = findMatches(uniqueFeed).sort((a, b) => {
    const valA = a.matched.reduce((s, h) => s + h.valueUsd, 0);
    const valB = b.matched.reduce((s, h) => s + h.valueUsd, 0);
    if (valB !== valA) return valB - valA;
    return Date.parse(b.item.postedAt) - Date.parse(a.item.postedAt);
  });

  const selectedMatches = matchedCandidates.slice(0, 6);
  const matchedHeadlines: MatchedHeadline[] = [];
  const priceSinceCache = new Map<string, PriceSinceHeadline>();

  for (let idx = 0; idx < selectedMatches.length; idx++) {
    const { item, matched } = selectedMatches[idx];
    const priceMoves: PriceSinceHeadline[] = [];
    for (const h of matched.slice(0, 3)) {
      const cacheKey = `${h.coinId}|${item.postedAt}`;
      let move = priceSinceCache.get(cacheKey);
      if (!move) {
        try {
          const ps = await cg.getPriceSince(h.coinId, item.postedAt);
          const t0Sec = Math.floor(new Date(item.postedAt).getTime() / 1000);
          const allPts = ps.data.prices ?? [];
          const afterPts = allPts.filter((p) => p[0] / 1000 >= t0Sec - 300);
          const first = afterPts[0] ?? allPts[0];
          const last = allPts.at(-1);
          if (first && last && first[1] > 0) {
            const step = Math.max(1, Math.floor(allPts.length / 28));
            const downsampled = allPts.filter(
              (_, i) => i % step === 0 || i === allPts.length - 1
            );
            move = {
              coinId: h.coinId,
              symbol: h.symbol,
              sinceIso: item.postedAt,
              thenAt: new Date(first[0]).toISOString(),
              nowAt: new Date(last[0]).toISOString(),
              priceThen: first[1],
              priceNow: last[1],
              changePct: round(((last[1] - first[1]) / first[1]) * 100, 2),
              pointsCount: allPts.length,
              series: downsampled,
              callId: ps.callId,
            };
            priceSinceCache.set(cacheKey, move);
          }
        } catch {
          // Non-fatal if range chart unavailable for a coin
        }
      }
      if (move) priceMoves.push(move);
    }

    const affectedValueUsd = round(
      matched.reduce((s, h) => s + h.valueUsd, 0),
      2
    );
    const holdingsCallId = matched[0]?.refs.value ?? "";

    matchedHeadlines.push({
      id: `h${idx + 1}`,
      kind: item.kind,
      title: item.title,
      description: item.description,
      source: item.source,
      postedAt: item.postedAt,
      url: item.url,
      relatedCoinIds: item.relatedCoinIds,
      matchedHoldings: matched.map((h) => ({
        coinId: h.coinId,
        symbol: h.symbol,
        valueUsd: h.valueUsd,
      })),
      affectedValueUsd,
      affectedPortfolioPct:
        totalValueUsd > 0 ? round((affectedValueUsd / totalValueUsd) * 100, 1) : 0,
      priceMoves,
      discoveryCallId: item.callId,
      holdingsCallId,
    });
  }

  // 7. Compose strictly grounded executive summary & bullets
  const holdingCallIds = citeIds(holdings.map((h) => h.refs.value));
  const touchedHoldingIds = new Set(
    matchedHeadlines.flatMap((m) => m.matchedHoldings.map((h) => h.coinId))
  );
  const touchedValueUsd = round(
    holdings
      .filter((h) => touchedHoldingIds.has(h.coinId))
      .reduce((s, h) => s + h.valueUsd, 0),
    2
  );
  const newsCallIds = citeIds(matchedHeadlines.map((m) => m.discoveryCallId));

  let headlineSummary: CitedBullet;
  if (matchedHeadlines.length > 0) {
    const refs = citeIds([...holdingCallIds, ...newsCallIds]);
    headlineSummary = {
      text: `Solana wallet holds ${formatCite(holdingCallIds, `${holdings.length} valued tokens`)} worth ${formatCite(holdingCallIds, fmtUsdCompact(totalValueUsd))}; ${formatCite(newsCallIds, `${touchedHoldingIds.size} held tokens`)} (${formatCite(refs, fmtUsdCompact(touchedValueUsd))}) appear across ${formatCite(newsCallIds, `${matchedHeadlines.length} recent CoinGecko headlines`)}.`,
      citations: refs,
    };
  } else {
    const refs = citeIds(holdingCallIds);
    headlineSummary = {
      text: `Solana wallet holds ${formatCite(refs, `${holdings.length} valued tokens`)} worth ${formatCite(refs, fmtUsdCompact(totalValueUsd))}; ${formatCite([globalMarket.callId], `global crypto market cap is ${fmtUsdCompact(globalMarket.totalMarketCapUsd)}`)} (${formatCite([globalMarket.callId], fmtPct(globalMarket.marketCapChange24hPct))} in 24h).`,
      citations: citeIds([...refs, globalMarket.callId]),
    };
  }

  const bullets: CitedBullet[] = [];

  if (portfolioSeries) {
    const refs = citeIds([...portfolioSeries.callIds, globalMarket.callId]);
    bullets.push({
      text: `24h Portfolio Trajectory: ${formatCite(portfolioSeries.callIds, fmtPct(portfolioSeries.changePct))} across ${portfolioSeries.coveredCoins.join(", ")} (${formatCite(portfolioSeries.callIds, `${portfolioSeries.coveragePct}%`)} of value) vs global market ${formatCite([globalMarket.callId], fmtPct(globalMarket.marketCapChange24hPct))} (agent-computed spread: ${formatCite(refs, fmtPct(portfolioVsMarketAlphaPct ?? 0))}).`,
      citations: refs,
    });
  }

  for (const mh of matchedHeadlines.slice(0, 3)) {
    const leadMove = mh.priceMoves[0];
    const refs = citeIds([
      mh.discoveryCallId,
      mh.holdingsCallId,
      leadMove?.callId,
    ]);
    const moveText = leadMove
      ? ` — ${leadMove.symbol} moved ${formatCite([leadMove.callId], fmtPct(leadMove.changePct))} (${fmtPrice(leadMove.priceThen)} -> ${fmtPrice(leadMove.priceNow)}) since publication`
      : "";
    bullets.push({
      text: `${mh.kind === "insight" ? "Insight" : "Headline"} (${mh.source}): "${mh.title}" touches ${mh.matchedHoldings.map((h) => `**${h.symbol}**`).join(", ")} worth ${formatCite([mh.holdingsCallId], fmtUsdCompact(mh.affectedValueUsd))}${moveText} ${formatCite([mh.discoveryCallId], "(feed)")}.`,
      citations: refs,
    });
  }

  bullets.push({
    text: `Solana RPC Verification: Mainnet slot ${formatCite([solanaRpc.callIds.slot], `#${solanaRpc.slot.toLocaleString("en-US")}`)} confirms ${formatCite([solanaRpc.callIds.balance], `${solanaRpc.nativeSolBalance.toFixed(4)} SOL`)} and ${formatCite([solanaRpc.callIds.splTokens, solanaRpc.callIds.token2022], `${solanaRpc.totalActiveTokenAccounts} active SPL/Token-2022 accounts`)}.`,
    citations: citeIds([
      solanaRpc.callIds.slot,
      solanaRpc.callIds.balance,
      solanaRpc.callIds.splTokens,
      solanaRpc.callIds.token2022,
    ]),
  });

  if (movers.available && movers.callId && movers.topGainers.length > 0) {
    const g = movers.topGainers[0];
    const l = movers.topLosers[0];
    const refs = citeIds([movers.callId, trending.callId]);
    const topTrend = trending.coins[0];
    bullets.push({
      text: `Market Movers & Search: Top 24h gainer **${g.symbol}** (${formatCite([movers.callId], fmtPct(g.changePct ?? 0))}), top loser **${l.symbol}** (${formatCite([movers.callId], fmtPct(l.changePct ?? 0))}); #1 trending on CoinGecko is **${topTrend?.symbol ?? "N/A"}** (${formatCite([trending.callId], `${topTrend?.change24hPct !== null ? fmtPct(topTrend.change24hPct) : "n/a"}`)}).`,
      citations: refs,
    });
  }

  const report: BriefingReport = {
    version: "1.0.0",
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - tStart,
    apiMode: cg.mode,
    walletAddress,
    network: "solana",
    totalValueUsd,
    listedTokensCount: holdings.length,
    unlistedOrUnpricedCount,
    portfolioVsMarketAlphaPct,
    headlineSummary,
    bullets,
    holdings,
    solanaRpc,
    tokenSafety,
    matchedHeadlines,
    unmatchedNewsCount: Math.max(0, uniqueFeed.length - matchedCandidates.length),
    insightsAvailable,
    portfolioSeries,
    globalMarket,
    movers,
    trending,
    solanaTrendingPools,
    walletPnl,
    calls: ledger.getAll(),
    attribution:
      "Data powered by CoinGecko API (https://www.coingecko.com/en/api) and Solana Mainnet JSON-RPC.",
    disclaimer:
      "Agent-computed summaries, risk flags, and relative performance metrics are calculated locally by this agent, not CoinGecko API fields. Informational only — not financial advice.",
  };

  report.grounding = verifyBriefingGrounding(report);

  await mkdir(runsDir, { recursive: true });
  const stamp = report.generatedAt.replace(/[:.]/g, "-");
  await writeFile(
    path.join(runsDir, "latest.json"),
    JSON.stringify(report, null, 2),
    "utf8"
  );
  await writeFile(
    path.join(runsDir, `briefing-${stamp}.json`),
    JSON.stringify(report, null, 2),
    "utf8"
  );
  await writeFile(
    path.join(runsDir, "latest.md"),
    formatMarkdown(report),
    "utf8"
  );

  return report;
}
