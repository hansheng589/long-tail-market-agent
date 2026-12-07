export type ApiSource = "coingecko" | "solana-rpc";

export interface CallRecord {
  id: string;
  source: ApiSource;
  method: string;
  endpoint: string;
  params: Record<string, string | number | boolean>;
  status: number;
  latencyMs: number;
  cached: boolean;
  timestamp: string;
  xrayGroup: string;
  summary: string;
  rawTrimmed: unknown;
}

export interface Holding {
  symbol: string;
  name: string;
  coinId: string;
  mint: string;
  tokenType: string;
  amount: number;
  priceUsd: number;
  valueUsd: number;
  change24hPct: number | null;
  weightPct: number;
  refs: {
    amount: string;
    price: string;
    value: string;
    change24h: string;
  };
}

export interface RpcTokenPreview {
  mint: string;
  program: "spl-token" | "token-2022";
  amountUi: number;
  decimals: number;
}

export interface SolanaRpcVerification {
  rpcUrl: string;
  walletAddress: string;
  slot: number;
  nativeSolBalance: number;
  splTokenAccountsCount: number;
  token2022AccountsCount: number;
  totalActiveTokenAccounts: number;
  topRpcTokens: RpcTokenPreview[];
  solBalanceDiffPct: number | null;
  callIds: {
    slot: string;
    balance: string;
    splTokens: string;
    token2022: string;
  };
}

export interface TokenSafetyInfo {
  mint: string;
  symbol: string;
  name: string;
  gtScore: number | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  holdersCount: number | null;
  top10HoldersPct: number | null;
  topPoolName: string | null;
  topPoolDex: string | null;
  topPoolAddress: string | null;
  topPoolLiquidityUsd: number | null;
  topPoolVolume24hUsd: number | null;
  agentRiskFlags: string[];
  callIds: {
    tokenInfo: string | null;
    topPools: string | null;
  };
}

export interface PriceSinceHeadline {
  coinId: string;
  symbol: string;
  sinceIso: string;
  thenAt: string;
  nowAt: string;
  priceThen: number;
  priceNow: number;
  changePct: number;
  pointsCount: number;
  series: Array<[number, number]>;
  callId: string;
}

export interface MatchedHeadline {
  id: string;
  kind: "news" | "insight";
  title: string;
  description?: string;
  source: string;
  postedAt: string;
  url: string;
  relatedCoinIds: string[];
  matchedHoldings: Array<{
    coinId: string;
    symbol: string;
    valueUsd: number;
  }>;
  affectedValueUsd: number;
  affectedPortfolioPct: number;
  priceMoves: PriceSinceHeadline[];
  discoveryCallId: string;
  holdingsCallId: string;
}

export interface PortfolioSeries {
  startUsd: number;
  endUsd: number;
  changePct: number;
  coveragePct: number;
  coveredCoins: string[];
  series: Array<[number, number]>;
  callIds: string[];
}

export interface GlobalMarketSummary {
  totalMarketCapUsd: number;
  totalVolume24hUsd: number;
  marketCapChange24hPct: number;
  dominance: Array<{ symbol: string; pct: number }>;
  activeCryptocurrencies: number | null;
  updatedAt: string | null;
  callId: string;
}

export interface MoverCoin {
  id: string;
  symbol: string;
  name: string;
  marketCapRank: number | null;
  priceUsd: number | null;
  changePct: number | null;
  heldByWallet: boolean;
}

export interface MarketMovers {
  duration: string;
  available: boolean;
  note?: string;
  topGainers: MoverCoin[];
  topLosers: MoverCoin[];
  callId: string | null;
}

export interface TrendingSummary {
  coins: Array<{
    id: string;
    symbol: string;
    name: string;
    marketCapRank: number | null;
    priceUsd: number | null;
    change24hPct: number | null;
    heldByWallet: boolean;
  }>;
  callId: string;
}

export interface SolanaTrendingPool {
  name: string;
  address: string;
  dex: string;
  baseTokenSymbol: string;
  quoteTokenSymbol: string;
  priceUsd: number | null;
  priceChange24hPct: number | null;
  volume24hUsd: number | null;
  reserveUsd: number | null;
  callId: string;
}

export interface WalletPnlSummary {
  available: boolean;
  note?: string;
  totalRealizedPnlUsd: number | null;
  totalUnrealizedPnlUsd: number | null;
  tokensTraded: number | null;
  topTokens: Array<{
    symbol: string;
    address: string;
    realizedPnlUsd: number | null;
    unrealizedPnlUsd: number | null;
    buys: number;
    sells: number;
  }>;
  callId: string | null;
}

export interface CitedBullet {
  text: string;
  citations: string[];
}

export interface GroundingVerificationResult {
  passed: boolean;
  checksRun: number;
  citationsVerified: number;
  errors: string[];
}

export interface BriefingReport {
  version: string;
  generatedAt: string;
  durationMs: number;
  apiMode: "pro" | "free-public";
  walletAddress: string;
  network: "solana";
  totalValueUsd: number;
  listedTokensCount: number;
  unlistedOrUnpricedCount: number;
  portfolioVsMarketAlphaPct: number | null;
  headlineSummary: CitedBullet;
  bullets: CitedBullet[];
  holdings: Holding[];
  solanaRpc: SolanaRpcVerification;
  tokenSafety: TokenSafetyInfo[];
  matchedHeadlines: MatchedHeadline[];
  unmatchedNewsCount: number;
  insightsAvailable: boolean;
  portfolioSeries: PortfolioSeries | null;
  globalMarket: GlobalMarketSummary;
  movers: MarketMovers;
  trending: TrendingSummary;
  solanaTrendingPools: SolanaTrendingPool[];
  walletPnl: WalletPnlSummary;
  calls: CallRecord[];
  grounding?: GroundingVerificationResult;
  attribution: string;
  disclaimer: string;
}

export interface WatchState {
  walletAddress: string;
  lastRunAt: string | null;
  lastPortfolioUsd: number | null;
  seenHeadlineUrls: string[];
  lastPrices: Record<string, number>;
}

export interface WatchDiff {
  newHeadlines: MatchedHeadline[];
  portfolioDeltaUsd: number | null;
  portfolioDeltaPct: number | null;
  significantMoves: Array<{
    symbol: string;
    coinId: string;
    change24hPct: number;
    valueUsd: number;
    callId: string;
  }>;
  shouldNotify: boolean;
}
