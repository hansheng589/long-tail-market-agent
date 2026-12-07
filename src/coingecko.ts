import type { ResponseCache } from "./cache.js";
import type { CallLedger } from "./ledger.js";

const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const FREE_BASE = "https://api.coingecko.com/api/v3";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class CoinGeckoHttpError extends Error {
  readonly status: number;
  readonly callId: string;
  readonly path: string;

  constructor(status: number, callId: string, path: string, message: string) {
    super(message);
    this.name = "CoinGeckoHttpError";
    this.status = status;
    this.callId = callId;
    this.path = path;
  }
}

export interface CoinGeckoClientOptions {
  apiKey?: string;
  ledger: CallLedger;
  cache: ResponseCache;
  bypassCache?: boolean;
}

function round(v: number | null | undefined, digits = 4): number | null {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  const factor = 10 ** digits;
  return Math.round(v * factor) / factor;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : null;
}

export function downsampleSeries(
  points: Array<[number, number]>,
  maxPoints = 48
): Array<[number, number]> {
  if (points.length <= maxPoints) {
    return points.map(([t, p]) => [t, Math.round(p * 1e8) / 1e8]);
  }
  const step = (points.length - 1) / (maxPoints - 1);
  return Array.from({ length: maxPoints }, (_, i) => {
    const [t, p] = points[Math.round(i * step)];
    return [t, Math.round(p * 1e8) / 1e8] as [number, number];
  });
}

/**
 * CoinGecko API client supporting Pro Analyst mode (x-cg-pro-api-key) and
 * automatic Free Public API fallback when COINGECKO_API_KEY is unset.
 */
export class CoinGeckoClient {
  readonly mode: "pro" | "free-public";
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly ledger: CallLedger;
  private readonly cache: ResponseCache;
  private readonly bypassCache: boolean;
  private lastRequestAt = 0;

  constructor(opts: CoinGeckoClientOptions) {
    this.apiKey = (opts.apiKey ?? "").trim();
    this.mode = this.apiKey.length > 0 ? "pro" : "free-public";
    this.baseUrl = this.mode === "pro" ? PRO_BASE : FREE_BASE;
    this.ledger = opts.ledger;
    this.cache = opts.cache;
    this.bypassCache = Boolean(opts.bypassCache);
  }

  private async pace(): Promise<void> {
    const minDelayMs = this.mode === "pro" ? 130 : 2100;
    const elapsed = Date.now() - this.lastRequestAt;
    if (elapsed < minDelayMs) {
      await sleep(minDelayMs - elapsed);
    }
    this.lastRequestAt = Date.now();
  }

  async get<T>(
    apiPath: string,
    params: Record<string, string | number | boolean | undefined>,
    meta: {
      xrayGroup: string;
      ttlSeconds?: number;
      summarize: (data: T) => string;
      trim: (data: T) => unknown;
    }
  ): Promise<{ callId: string; data: T }> {
    const cleanParams: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") cleanParams[k] = v;
    }

    if (!this.bypassCache) {
      const hit = await this.cache.get<T>(`cg-${this.mode}`, apiPath, cleanParams);
      if (hit !== null) {
        const rec = this.ledger.record({
          source: "coingecko",
          method: "GET",
          endpoint: apiPath,
          params: cleanParams,
          status: 200,
          latencyMs: 0,
          cached: true,
          xrayGroup: meta.xrayGroup,
          summary: meta.summarize(hit),
          rawTrimmed: meta.trim(hit),
        });
        return { callId: rec.id, data: hit };
      }
    }

    const qs = new URLSearchParams(
      Object.entries(cleanParams).map(([k, v]) => [k, String(v)])
    ).toString();
    const url = `${this.baseUrl}${apiPath}${qs ? `?${qs}` : ""}`;

    for (let attempt = 0; attempt < 3; attempt++) {
      await this.pace();
      const t0 = performance.now();
      const headers: Record<string, string> = { accept: "application/json" };
      if (this.mode === "pro") {
        headers["x-cg-pro-api-key"] = this.apiKey;
      }

      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(20_000),
      });
      const latencyMs = performance.now() - t0;

      if (res.status === 429 && attempt < 2) {
        const waitMs = (attempt + 1) * (this.mode === "pro" ? 2000 : 8000);
        await sleep(waitMs);
        continue;
      }

      if (!res.ok) {
        const errBody = (await res.text()).slice(0, 240);
        const rec = this.ledger.record({
          source: "coingecko",
          method: "GET",
          endpoint: apiPath,
          params: cleanParams,
          status: res.status,
          latencyMs,
          cached: false,
          xrayGroup: meta.xrayGroup,
          summary: `HTTP ${res.status} on ${apiPath}`,
          rawTrimmed: { error: errBody },
        });
        throw new CoinGeckoHttpError(
          res.status,
          rec.id,
          apiPath,
          `HTTP ${res.status} for ${apiPath}`
        );
      }

      const data = (await res.json()) as T;
      await this.cache.set(
        `cg-${this.mode}`,
        apiPath,
        cleanParams,
        data,
        meta.ttlSeconds
      );

      const rec = this.ledger.record({
        source: "coingecko",
        method: "GET",
        endpoint: apiPath,
        params: cleanParams,
        status: res.status,
        latencyMs,
        cached: false,
        xrayGroup: meta.xrayGroup,
        summary: meta.summarize(data),
        rawTrimmed: meta.trim(data),
      });
      return { callId: rec.id, data };
    }

    throw new Error(`Exceeded retries for ${apiPath}`);
  }

  async getWalletBalances(address: string) {
    type Raw = {
      data?: {
        attributes?: {
          total_value_usd?: string | number;
          total_holdings?: number;
          balances?: Array<{
            symbol?: string;
            name?: string;
            address?: string;
            token_type?: string;
            coingecko_coin_id?: string | null;
            balance?: string | number;
            balance_raw?: string | number;
            decimals?: number;
            price_usd?: string | number | null;
            value_usd?: string | number | null;
            h24_price_change_percentage?: string | number | null;
          }>;
        };
      };
    };

    return this.get<Raw>(
      `/onchain/wallets/${encodeURIComponent(address)}/balances`,
      { networks: "solana", per_page: 100, value_usd_min: 1 },
      {
        xrayGroup: "holdings",
        summarize: (d) => {
          const b = d.data?.attributes?.balances ?? [];
          return `${b.length} Solana holdings >= $1 returned`;
        },
        trim: (d) => {
          const a = d.data?.attributes ?? {};
          return {
            total_value_usd: a.total_value_usd,
            total_holdings: a.total_holdings,
            top_balances: (a.balances ?? []).slice(0, 25).map((x) => ({
              symbol: x.symbol,
              coin_id: x.coingecko_coin_id,
              address: x.address,
              balance: x.balance,
              price_usd: x.price_usd,
              value_usd: x.value_usd,
              h24_pct: x.h24_price_change_percentage,
            })),
          };
        },
      }
    );
  }

  async getWalletPnl(address: string) {
    type Raw = {
      data?: {
        attributes?: {
          total_realized_pnl_usd?: string | number;
          total_unrealized_pnl_usd?: string | number;
          total_tokens?: number;
          token_stats?: Array<{
            symbol?: string;
            address?: string;
            realized_pnl_usd?: string | number;
            unrealized_pnl_usd?: string | number;
            total_buy_count?: number;
            total_sell_count?: number;
          }>;
        };
      };
    };

    return this.get<Raw>(
      `/onchain/wallets/${encodeURIComponent(address)}/pnl`,
      { networks: "solana", per_page: 20 },
      {
        xrayGroup: "pnl",
        summarize: (d) => {
          const a = d.data?.attributes;
          return `PnL across ${a?.total_tokens ?? 0} traded tokens`;
        },
        trim: (d) => {
          const a = d.data?.attributes ?? {};
          return {
            total_realized_pnl_usd: round(num(a.total_realized_pnl_usd), 2),
            total_unrealized_pnl_usd: round(num(a.total_unrealized_pnl_usd), 2),
            tokens_traded: a.total_tokens ?? null,
            top_tokens: (a.token_stats ?? []).slice(0, 10),
          };
        },
      }
    );
  }

  async getTokenInfo(mint: string) {
    type Raw = {
      data?: {
        attributes?: {
          address?: string;
          name?: string;
          symbol?: string;
          gt_score?: number | null;
          mint_authority?: string | null;
          freeze_authority?: string | null;
          holders?: {
            count?: number | null;
            distribution_percentage?: {
              top_10?: number | string | null;
            };
          };
        };
      };
    };

    return this.get<Raw>(
      `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/info`,
      {},
      {
        xrayGroup: "safety",
        ttlSeconds: 300,
        summarize: (d) => {
          const a = d.data?.attributes;
          return `${a?.symbol ?? mint.slice(0, 6)} GT Score=${a?.gt_score ?? "n/a"}, holders=${a?.holders?.count ?? "n/a"}`;
        },
        trim: (d) => {
          const a = d.data?.attributes ?? {};
          return {
            symbol: a.symbol,
            name: a.name,
            gt_score: a.gt_score,
            mint_authority: a.mint_authority,
            freeze_authority: a.freeze_authority,
            holders: a.holders,
          };
        },
      }
    );
  }

  async getTokenWithTopPools(mint: string) {
    type PoolItem = {
      id?: string;
      type?: string;
      attributes?: {
        name?: string;
        address?: string;
        reserve_in_usd?: string | number;
        volume_usd?: { h24?: string | number };
      };
      relationships?: {
        dex?: { data?: { id?: string } };
      };
    };
    type Raw = {
      data?: {
        attributes?: {
          symbol?: string;
          name?: string;
          price_usd?: string | number;
          total_reserve_in_usd?: string | number;
          coingecko_coin_id?: string | null;
        };
      };
      included?: PoolItem[];
    };

    return this.get<Raw>(
      `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}`,
      { include: "top_pools" },
      {
        xrayGroup: "solana-pools",
        ttlSeconds: 180,
        summarize: (d) => {
          const pools = (d.included ?? []).filter((x) => x.type === "pool");
          return `${d.data?.attributes?.symbol ?? mint.slice(0, 6)}: ${pools.length} top Solana pools`;
        },
        trim: (d) => ({
          token: d.data?.attributes?.symbol,
          total_reserve_in_usd: d.data?.attributes?.total_reserve_in_usd,
          top_pools: (d.included ?? [])
            .filter((x) => x.type === "pool")
            .slice(0, 3)
            .map((p) => ({
              name: p.attributes?.name,
              address: p.attributes?.address,
              dex: p.relationships?.dex?.data?.id,
              reserve_in_usd: p.attributes?.reserve_in_usd,
              volume_24h: p.attributes?.volume_usd?.h24,
            })),
        }),
      }
    );
  }

  async getSolanaTrendingPools() {
    type Raw = {
      data?: Array<{
        attributes?: {
          name?: string;
          address?: string;
          base_token_price_usd?: string | number;
          price_change_percentage?: { h24?: string | number };
          volume_usd?: { h24?: string | number };
          reserve_in_usd?: string | number;
        };
        relationships?: {
          dex?: { data?: { id?: string } };
        };
      }>;
    };

    return this.get<Raw>(
      "/onchain/networks/solana/trending_pools",
      { page: 1 },
      {
        xrayGroup: "solana-pools",
        summarize: (d) => `${(d.data ?? []).length} trending Solana DEX pools`,
        trim: (d) =>
          (d.data ?? []).slice(0, 8).map((p) => ({
            name: p.attributes?.name,
            address: p.attributes?.address,
            dex: p.relationships?.dex?.data?.id,
            price_usd: p.attributes?.base_token_price_usd,
            change_24h_pct: p.attributes?.price_change_percentage?.h24,
            volume_24h_usd: p.attributes?.volume_usd?.h24,
            reserve_in_usd: p.attributes?.reserve_in_usd,
          })),
      }
    );
  }

  async getSimpleTokenPrices(mints: string[]) {
    type Raw = Record<string, { usd?: number; usd_24h_change?: number }>;
    const addresses = mints.slice(0, 30).join(",");
    return this.get<Raw>(
      "/simple/token_price/solana",
      {
        contract_addresses: addresses,
        vs_currencies: "usd",
        include_24hr_change: "true",
      },
      {
        xrayGroup: "holdings",
        summarize: (d) => `Simple token prices for ${Object.keys(d).length} Solana mints`,
        trim: (d) => d,
      }
    );
  }

  async getOnchainTokenPrices(mints: string[]) {
    type Raw = {
      data?: {
        attributes?: {
          token_prices?: Record<string, string | number>;
          h24_price_change_percentage?: Record<string, string | number>;
        };
      };
    };
    const addresses = mints.slice(0, 30).join(",");
    return this.get<Raw>(
      `/onchain/simple/networks/solana/token_price/${encodeURIComponent(addresses)}`,
      { include_24hr_price_change: "true" },
      {
        xrayGroup: "holdings",
        summarize: (d) => {
          const count = Object.keys(d.data?.attributes?.token_prices ?? {}).length;
          return `Onchain prices for ${count} Solana mints`;
        },
        trim: (d) => d.data?.attributes ?? {},
      }
    );
  }

  async getNews(page = 1, coinId = "") {
    type NewsItem = {
      title?: string;
      type?: string;
      source_name?: string;
      posted_at?: string;
      related_coin_ids?: string[];
      url?: string;
    };
    return this.get<NewsItem[]>(
      "/news",
      { per_page: 20, page, coin_id: coinId || undefined },
      {
        xrayGroup: "news",
        summarize: (d) => `${Array.isArray(d) ? d.length : 0} news items (page ${page}${coinId ? `, ${coinId}` : ""})`,
        trim: (d) =>
          (Array.isArray(d) ? d : []).slice(0, 12).map((x) => ({
            title: x.title,
            source: x.source_name,
            posted_at: x.posted_at,
            related_coin_ids: x.related_coin_ids ?? [],
            url: x.url,
          })),
      }
    );
  }

  async getInsights(page = 1, coinId = "") {
    type InsightItem = {
      title?: string;
      description?: string;
      posted_at?: string;
      related_coin_ids?: string[];
      url?: string;
    };
    return this.get<InsightItem[]>(
      "/insights",
      { per_page: 20, page, coin_id: coinId || undefined },
      {
        xrayGroup: "news",
        summarize: (d) => `${Array.isArray(d) ? d.length : 0} CoinGecko insights (page ${page})`,
        trim: (d) =>
          (Array.isArray(d) ? d : []).slice(0, 10).map((x) => ({
            title: x.title,
            posted_at: x.posted_at,
            related_coin_ids: x.related_coin_ids ?? [],
          })),
      }
    );
  }

  async getPriceSince(coinId: string, sinceIso: string) {
    type Raw = { prices?: Array<[number, number]> };
    const t0Sec = Math.floor(new Date(sinceIso).getTime() / 1000);
    const nowSec = Math.floor(Date.now() / 1000);
    const fromSec = Math.min(t0Sec - 600, nowSec - 3600);

    return this.get<Raw>(
      `/coins/${encodeURIComponent(coinId)}/market_chart/range`,
      { vs_currency: "usd", from: fromSec, to: nowSec },
      {
        xrayGroup: "price-since",
        summarize: (d) => `${coinId}: ${(d.prices ?? []).length} price points since ${sinceIso}`,
        trim: (d) => {
          const pts = (d.prices ?? []).filter((p) => p[0] / 1000 >= t0Sec - 300);
          const first = pts[0] ?? d.prices?.[0];
          const last = d.prices?.at(-1);
          return {
            coin_id: coinId,
            points: pts.length,
            price_then: first?.[1] ?? null,
            price_now: last?.[1] ?? null,
            change_pct:
              first && last && first[1] > 0
                ? round(((last[1] - first[1]) / first[1]) * 100, 2)
                : null,
            series: downsampleSeries(d.prices ?? [], 32),
          };
        },
      }
    );
  }

  async getPriceHistory(coinId: string, days = 1) {
    type Raw = { prices?: Array<[number, number]> };
    return this.get<Raw>(
      `/coins/${encodeURIComponent(coinId)}/market_chart`,
      { vs_currency: "usd", days },
      {
        xrayGroup: "chart",
        summarize: (d) => `${coinId}: ${(d.prices ?? []).length} points (${days}d)`,
        trim: (d) => ({
          coin_id: coinId,
          points: (d.prices ?? []).length,
          series: downsampleSeries(d.prices ?? [], 40),
        }),
      }
    );
  }

  async getTopMovers(duration: "1h" | "24h" | "7d" = "24h") {
    type MoverRow = {
      id?: string;
      symbol?: string;
      name?: string;
      market_cap_rank?: number | null;
      usd?: number | null;
      [key: string]: unknown;
    };
    type Raw = {
      top_gainers?: MoverRow[];
      top_losers?: MoverRow[];
    };

    return this.get<Raw>(
      "/coins/top_gainers_losers",
      { vs_currency: "usd", duration, top_coins: "1000" },
      {
        xrayGroup: "movers",
        summarize: (d) =>
          `${(d.top_gainers ?? []).length} gainers, ${(d.top_losers ?? []).length} losers (${duration})`,
        trim: (d) => ({
          top_gainers: (d.top_gainers ?? []).slice(0, 6),
          top_losers: (d.top_losers ?? []).slice(0, 6),
        }),
      }
    );
  }

  async getTrending() {
    type Raw = {
      coins?: Array<{
        item?: {
          id?: string;
          symbol?: string;
          name?: string;
          market_cap_rank?: number | null;
          data?: {
            price?: number | string;
            price_change_percentage_24h?: { usd?: number };
          };
        };
      }>;
    };

    return this.get<Raw>(
      "/search/trending",
      {},
      {
        xrayGroup: "trending",
        summarize: (d) => `${(d.coins ?? []).length} trending coins`,
        trim: (d) =>
          (d.coins ?? []).slice(0, 10).map((c) => ({
            id: c.item?.id,
            symbol: c.item?.symbol,
            name: c.item?.name,
            rank: c.item?.market_cap_rank,
            price_usd: c.item?.data?.price,
            change_24h_pct: c.item?.data?.price_change_percentage_24h?.usd,
          })),
      }
    );
  }

  async getGlobal() {
    type Raw = {
      data?: {
        total_market_cap?: { usd?: number };
        total_volume?: { usd?: number };
        market_cap_change_percentage_24h_usd?: number;
        market_cap_percentage?: Record<string, number>;
        active_cryptocurrencies?: number;
        updated_at?: number;
      };
    };

    return this.get<Raw>(
      "/global",
      {},
      {
        xrayGroup: "market",
        summarize: (d) =>
          `Global mcap $${((d.data?.total_market_cap?.usd ?? 0) / 1e12).toFixed(2)}T (${round(d.data?.market_cap_change_percentage_24h_usd, 2)}%)`,
        trim: (d) => d.data ?? {},
      }
    );
  }

  async getSimplePrices(coinIds: string[]) {
    type Raw = Record<
      string,
      { usd?: number; usd_market_cap?: number; usd_24h_change?: number }
    >;
    return this.get<Raw>(
      "/simple/price",
      {
        ids: coinIds.slice(0, 50).join(","),
        vs_currencies: "usd",
        include_market_cap: "true",
        include_24hr_change: "true",
      },
      {
        xrayGroup: "market",
        summarize: (d) => `Prices for ${Object.keys(d).length} coins`,
        trim: (d) => d,
      }
    );
  }
}
