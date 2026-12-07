import assert from "node:assert/strict";
import test from "node:test";
import { CallLedger, sanitizeString } from "../src/ledger.js";
import { isValidSolanaAddress } from "../src/solana-rpc.js";
import { diffBriefing, nextWatchState } from "../src/state.js";
import type { BriefingReport } from "../src/types.js";
import { verifyBriefingGrounding } from "../src/verify-grounding.js";

function sampleReport(): BriefingReport {
  const ledger = new CallLedger();
  const cBal = ledger.record({
    source: "coingecko",
    method: "GET",
    endpoint: "/onchain/wallets/test/balances",
    status: 200,
    latencyMs: 120,
    cached: false,
    xrayGroup: "holdings",
    summary: "1 token",
    rawTrimmed: {},
  });
  const cGlobal = ledger.record({
    source: "coingecko",
    method: "GET",
    endpoint: "/global",
    status: 200,
    latencyMs: 90,
    cached: false,
    xrayGroup: "market",
    summary: "Global",
    rawTrimmed: { total_market_cap: { usd: 2500000000000 } },
  });
  const cNews = ledger.record({
    source: "coingecko",
    method: "GET",
    endpoint: "/news",
    status: 200,
    latencyMs: 80,
    cached: false,
    xrayGroup: "news",
    summary: "News",
    rawTrimmed: [],
  });
  const cRange = ledger.record({
    source: "coingecko",
    method: "GET",
    endpoint: "/coins/solana/market_chart/range",
    status: 200,
    latencyMs: 85,
    cached: false,
    xrayGroup: "price-since",
    summary: "Range",
    rawTrimmed: {},
  });
  const sSlot = ledger.record({
    source: "solana-rpc",
    method: "POST",
    endpoint: "getSlot",
    status: 200,
    latencyMs: 55,
    cached: false,
    xrayGroup: "solana",
    summary: "Slot",
    rawTrimmed: { slot: 310000000 },
  });
  const sBal = ledger.record({
    source: "solana-rpc",
    method: "POST",
    endpoint: "getBalance",
    status: 200,
    latencyMs: 50,
    cached: false,
    xrayGroup: "solana",
    summary: "Balance",
    rawTrimmed: { sol: 10 },
  });

  return {
    version: "1.0.0",
    generatedAt: "2026-12-07T12:00:00.000Z",
    durationMs: 400,
    apiMode: "pro",
    walletAddress: "AVPKzX2QZ8E23SWR728yhMTnnqr9UjAZdgemfaE3qHg5",
    network: "solana",
    totalValueUsd: 1500,
    listedTokensCount: 1,
    unlistedOrUnpricedCount: 0,
    portfolioVsMarketAlphaPct: 1.5,
    headlineSummary: {
      text: `Wallet holds 1 token worth $1.50K [${cBal.id}].`,
      citations: [cBal.id],
    },
    bullets: [
      {
        text: `Solana slot #310000000 [${sSlot.id}] and global cap $2.50T [${cGlobal.id}].`,
        citations: [sSlot.id, cGlobal.id],
      },
    ],
    holdings: [
      {
        symbol: "SOL",
        name: "Solana",
        coinId: "solana",
        mint: "11111111111111111111111111111111",
        tokenType: "native",
        amount: 10,
        priceUsd: 150,
        valueUsd: 1500,
        change24hPct: 6.2,
        weightPct: 100,
        refs: {
          amount: cBal.id,
          price: cBal.id,
          value: cBal.id,
          change24h: cBal.id,
        },
      },
    ],
    solanaRpc: {
      rpcUrl: "https://api.mainnet-beta.solana.com",
      walletAddress: "AVPKzX2QZ8E23SWR728yhMTnnqr9UjAZdgemfaE3qHg5",
      slot: 310000000,
      nativeSolBalance: 10,
      splTokenAccountsCount: 2,
      token2022AccountsCount: 0,
      totalActiveTokenAccounts: 1,
      topRpcTokens: [],
      solBalanceDiffPct: 0,
      callIds: {
        slot: sSlot.id,
        balance: sBal.id,
        splTokens: sBal.id,
        token2022: sBal.id,
      },
    },
    tokenSafety: [],
    matchedHeadlines: [
      {
        id: "h1",
        kind: "news",
        title: "Solana ecosystem activity climbs",
        source: "CoinGecko News",
        postedAt: "2026-12-07T10:00:00.000Z",
        url: "https://example.com/solana-news",
        relatedCoinIds: ["solana"],
        matchedHoldings: [{ coinId: "solana", symbol: "SOL", valueUsd: 1500 }],
        affectedValueUsd: 1500,
        affectedPortfolioPct: 100,
        priceMoves: [
          {
            coinId: "solana",
            symbol: "SOL",
            sinceIso: "2026-12-07T10:00:00.000Z",
            thenAt: "2026-12-07T10:00:00.000Z",
            nowAt: "2026-12-07T12:00:00.000Z",
            priceThen: 145,
            priceNow: 150,
            changePct: 3.45,
            pointsCount: 24,
            series: [
              [1, 145],
              [2, 150],
            ],
            callId: cRange.id,
          },
        ],
        discoveryCallId: cNews.id,
        holdingsCallId: cBal.id,
      },
    ],
    unmatchedNewsCount: 0,
    insightsAvailable: false,
    portfolioSeries: null,
    globalMarket: {
      totalMarketCapUsd: 2500000000000,
      totalVolume24hUsd: 80000000000,
      marketCapChange24hPct: 1.2,
      dominance: [{ symbol: "BTC", pct: 55 }],
      activeCryptocurrencies: 15000,
      updatedAt: null,
      callId: cGlobal.id,
    },
    movers: {
      duration: "24h",
      available: false,
      topGainers: [],
      topLosers: [],
      callId: null,
    },
    trending: { coins: [], callId: cGlobal.id },
    solanaTrendingPools: [],
    walletPnl: {
      available: false,
      totalRealizedPnlUsd: null,
      totalUnrealizedPnlUsd: null,
      tokensTraded: null,
      topTokens: [],
      callId: null,
    },
    calls: ledger.getAll(),
    attribution: "Data powered by CoinGecko API",
    disclaimer: "Informational only",
  };
}

test("Solana base58 address validator accepts valid and rejects invalid", () => {
  assert.equal(isValidSolanaAddress("AVPKzX2QZ8E23SWR728yhMTnnqr9UjAZdgemfaE3qHg5"), true);
  assert.equal(isValidSolanaAddress("not-a-solana-wallet!"), false);
  assert.equal(isValidSolanaAddress("0x123456"), false);
});

test("Ledger strips CoinGecko key strings from recorded metadata", () => {
  const sanitized = sanitizeString("x-cg-pro-api-key=CG-ExampleSecretKeyValue12345");
  assert.equal(sanitized.includes("CG-ExampleSecretKeyValue12345"), false);
  assert.ok(sanitized.includes("[REDACTED_KEY]"));
});

test("Grounding verifier passes valid cited report and fails uncited claims", () => {
  const report = sampleReport();
  const res = verifyBriefingGrounding(report);
  assert.equal(res.passed, true, res.errors.join("; "));
  assert.ok(res.citationsVerified >= 5);

  const badReport = structuredClone(report);
  badReport.headlineSummary.text = "Wallet is worth $999M (uncited claim).";
  const badRes = verifyBriefingGrounding(badReport);
  assert.equal(badRes.passed, false);
  assert.ok(badRes.errors.length > 0);
});

test("Watch diff deduplicates seen headlines and flags new headlines", () => {
  const report = sampleReport();
  const emptyState = {
    walletAddress: report.walletAddress,
    lastRunAt: null,
    lastPortfolioUsd: null,
    seenHeadlineUrls: [],
    lastPrices: {},
  };
  const firstDiff = diffBriefing(report, emptyState, 5);
  assert.equal(firstDiff.newHeadlines.length, 1);
  assert.equal(firstDiff.significantMoves.length, 1);
  assert.equal(firstDiff.shouldNotify, true);

  const saved = nextWatchState(report, emptyState);
  const secondDiff = diffBriefing(report, saved, 10);
  assert.equal(secondDiff.newHeadlines.length, 0);
  assert.equal(secondDiff.significantMoves.length, 0);
  assert.equal(secondDiff.shouldNotify, false);
});
