import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BriefingReport, WatchDiff, WatchState } from "./types.js";

const MAX_SEEN_URLS = 500;

export async function loadWatchState(
  statePath: string,
  walletAddress: string
): Promise<WatchState> {
  try {
    const raw = await readFile(statePath, "utf8");
    const parsed = JSON.parse(raw) as WatchState;
    if (parsed.walletAddress === walletAddress) {
      return {
        walletAddress,
        lastRunAt: parsed.lastRunAt ?? null,
        lastPortfolioUsd: parsed.lastPortfolioUsd ?? null,
        seenHeadlineUrls: Array.isArray(parsed.seenHeadlineUrls)
          ? parsed.seenHeadlineUrls
          : [],
        lastPrices: parsed.lastPrices ?? {},
      };
    }
  } catch {
    // Fresh state
  }
  return {
    walletAddress,
    lastRunAt: null,
    lastPortfolioUsd: null,
    seenHeadlineUrls: [],
    lastPrices: {},
  };
}

export async function saveWatchState(
  statePath: string,
  state: WatchState
): Promise<void> {
  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(state, null, 2), "utf8");
}

export function diffBriefing(
  report: BriefingReport,
  prevState: WatchState,
  alertMovePct = 5
): WatchDiff {
  const seen = new Set(prevState.seenHeadlineUrls);
  const newHeadlines = report.matchedHeadlines.filter((h) => !seen.has(h.url));

  let portfolioDeltaUsd: number | null = null;
  let portfolioDeltaPct: number | null = null;
  if (
    prevState.lastPortfolioUsd !== null &&
    prevState.lastPortfolioUsd > 0
  ) {
    portfolioDeltaUsd =
      Math.round((report.totalValueUsd - prevState.lastPortfolioUsd) * 100) /
      100;
    portfolioDeltaPct =
      Math.round(
        ((report.totalValueUsd - prevState.lastPortfolioUsd) /
          prevState.lastPortfolioUsd) *
          10000
      ) / 100;
  }

  const significantMoves = report.holdings
    .filter(
      (h) =>
        h.change24hPct !== null && Math.abs(h.change24hPct) >= alertMovePct
    )
    .slice(0, 8)
    .map((h) => ({
      symbol: h.symbol,
      coinId: h.coinId,
      change24hPct: h.change24hPct as number,
      valueUsd: h.valueUsd,
      callId: h.refs.change24h,
    }));

  const shouldNotify = newHeadlines.length > 0 || significantMoves.length > 0;
  return {
    newHeadlines,
    portfolioDeltaUsd,
    portfolioDeltaPct,
    significantMoves,
    shouldNotify,
  };
}

export function nextWatchState(
  report: BriefingReport,
  prevState: WatchState
): WatchState {
  const mergedUrls = [
    ...report.matchedHeadlines.map((h) => h.url),
    ...prevState.seenHeadlineUrls,
  ];
  const seenHeadlineUrls = [...new Set(mergedUrls)].slice(0, MAX_SEEN_URLS);
  const lastPrices: Record<string, number> = {};
  for (const h of report.holdings) {
    if (h.coinId) lastPrices[h.coinId] = h.priceUsd;
  }

  return {
    walletAddress: report.walletAddress,
    lastRunAt: report.generatedAt,
    lastPortfolioUsd: report.totalValueUsd,
    seenHeadlineUrls,
    lastPrices,
  };
}

export async function postWebhook(
  webhookUrl: string,
  report: BriefingReport,
  diff: WatchDiff
): Promise<boolean> {
  if (!webhookUrl.trim()) return false;

  const lines = [
    `**Long Tail Solana Market Agent** — Wallet \`${report.walletAddress.slice(0, 6)}...${report.walletAddress.slice(-4)}\``,
    `Portfolio: $${report.totalValueUsd.toLocaleString("en-US", { maximumFractionDigits: 2 })} (${report.listedTokensCount} tokens)`,
    `New matched headlines: ${diff.newHeadlines.length} | Significant 24h moves: ${diff.significantMoves.length}`,
  ];
  for (const h of diff.newHeadlines.slice(0, 3)) {
    const m = h.priceMoves[0];
    lines.push(
      `- [${h.source}] ${h.title}${m ? ` (${m.symbol} ${m.changePct >= 0 ? "+" : ""}${m.changePct}% since headline [${m.callId}])` : ""}`
    );
  }
  const text = lines.join("\n");

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text,
      content: text,
      walletAddress: report.walletAddress,
      generatedAt: report.generatedAt,
      totalValueUsd: report.totalValueUsd,
      newHeadlinesCount: diff.newHeadlines.length,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}
