import type { BriefingReport, WatchDiff } from "./types.js";

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  brightGreen: "\x1b[92m",
  red: "\x1b[91m",
  cyan: "\x1b[36m",
  yellow: "\x1b[33m",
  magenta: "\x1b[35m",
  white: "\x1b[97m",
  gray: "\x1b[90m",
};

const SPARK_CHARS = "▁▂▃▄▅▆▇█";

export function asciiSparkline(series: Array<[number, number]>, width = 20): string {
  if (series.length < 2) return "";
  const vals = series.map((p) => p[1]);
  const step = Math.max(1, Math.floor(vals.length / width));
  const sampled = vals.filter((_, i) => i % step === 0).slice(0, width);
  const min = Math.min(...sampled);
  const max = Math.max(...sampled);
  const span = max - min || 1;
  return sampled
    .map((v) => {
      const idx = Math.min(
        SPARK_CHARS.length - 1,
        Math.max(0, Math.floor(((v - min) / span) * (SPARK_CHARS.length - 1)))
      );
      return SPARK_CHARS[idx];
    })
    .join("");
}

function usd(v: number): string {
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function usdCompact(v: number): string {
  const a = Math.abs(v);
  const s =
    a >= 1e12
      ? `${(a / 1e12).toFixed(2)}T`
      : a >= 1e9
        ? `${(a / 1e9).toFixed(2)}B`
        : a >= 1e6
          ? `${(a / 1e6).toFixed(2)}M`
          : a >= 1e3
            ? `${(a / 1e3).toFixed(1)}K`
            : a.toFixed(2);
  return `${v < 0 ? "-$" : "$"}${s}`;
}

function pctColor(v: number | null): string {
  if (v === null) return `${C.gray}n/a${C.reset}`;
  const str = `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
  return v >= 0 ? `${C.brightGreen}${str}${C.reset}` : `${C.red}${str}${C.reset}`;
}

function amountCompact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function priceFmt(v: number): string {
  return v >= 1
    ? "$" + v.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : "$" + v.toPrecision(4);
}

export function formatTerminalBriefing(report: BriefingReport): string {
  const out: string[] = [];
  const line = `${C.gray}${"─".repeat(78)}${C.reset}`;

  out.push("");
  out.push(`${C.cyan}${C.bold}┌──────────────────────────────────────────────────────────────────────────────┐${C.reset}`);
  out.push(`${C.cyan}${C.bold}│  LONG TAIL 24/7 SOLANA MARKET AGENT  ·  Grounded CoinGecko + Solana RPC      │${C.reset}`);
  out.push(`${C.cyan}${C.bold}└──────────────────────────────────────────────────────────────────────────────┘${C.reset}`);
  out.push(
    `  ${C.dim}Wallet:${C.reset} ${C.white}${report.walletAddress}${C.reset}  ${C.dim}| Mode:${C.reset} ${C.brightGreen}${report.apiMode === "pro" ? "CoinGecko Pro Analyst" : "Free Public Fallback"}${C.reset}`
  );
  out.push(
    `  ${C.dim}Generated:${C.reset} ${report.generatedAt}  ${C.dim}| Runtime:${C.reset} ${report.durationMs}ms  ${C.dim}| Calls:${C.reset} ${report.calls.length}`
  );
  out.push(line);

  // Executive Brief
  out.push(`${C.bold}${C.white}EXECUTIVE BRIEFING (100% Call-ID Grounded)${C.reset}`);
  out.push(`  ${report.headlineSummary.text}`);
  for (const b of report.bullets) {
    out.push(`  ${C.cyan}•${C.reset} ${b.text}`);
  }
  out.push(line);

  // Portfolio & Solana RPC KPIs
  const rpc = report.solanaRpc;
  out.push(
    `${C.bold}${C.white}PORTFOLIO & SOLANA RPC VERIFICATION${C.reset}  ` +
      `${C.dim}(Read-only RPC slot #${rpc.slot.toLocaleString("en-US")} [${rpc.callIds.slot}])${C.reset}`
  );
  const spark = report.portfolioSeries
    ? `  24h ${C.cyan}${asciiSparkline(report.portfolioSeries.series, 24)}${C.reset} ${pctColor(report.portfolioSeries.changePct)}`
    : "";
  out.push(
    `  Total Value: ${C.bold}${C.white}${usd(report.totalValueUsd)}${C.reset} (${report.listedTokensCount} listed, ${report.unlistedOrUnpricedCount} unpriced skipped)${spark}`
  );
  out.push(
    `  Native SOL (RPC): ${C.white}${rpc.nativeSolBalance.toFixed(4)} SOL${C.reset} [${rpc.callIds.balance}]  |  Active SPL/Token-2022 Accounts: ${C.white}${rpc.totalActiveTokenAccounts}${C.reset} [${rpc.callIds.splTokens},${rpc.callIds.token2022}]`
  );
  if (report.walletPnl.available && report.walletPnl.callId) {
    out.push(
      `  Onchain Wallet PnL [${report.walletPnl.callId}]: Realized ${usdCompact(report.walletPnl.totalRealizedPnlUsd ?? 0)} | Unrealized ${usdCompact(report.walletPnl.totalUnrealizedPnlUsd ?? 0)} (${report.walletPnl.tokensTraded ?? 0} tokens traded)`
    );
  }
  out.push("");
  out.push(
    `  ${C.dim}${"SYMBOL".padEnd(9)} ${"AMOUNT".padStart(14)} ${"PRICE".padStart(12)} ${"VALUE (USD)".padStart(14)} ${"24H".padStart(10)} ${"WEIGHT".padStart(8)}  REF${C.reset}`
  );
  for (const h of report.holdings.slice(0, 8)) {
    const sym = h.symbol.slice(0, 8).padEnd(9);
    const amt = amountCompact(h.amount).padStart(14);
    const pr = priceFmt(h.priceUsd).padStart(12);
    const val = usdCompact(h.valueUsd).padStart(14);
    const chgPlain =
      h.change24hPct === null
        ? "n/a"
        : `${h.change24hPct >= 0 ? "+" : ""}${h.change24hPct.toFixed(2)}%`;
    const chgColored =
      h.change24hPct === null
        ? `${C.gray}${chgPlain.padStart(10)}${C.reset}`
        : h.change24hPct >= 0
          ? `${C.brightGreen}${chgPlain.padStart(10)}${C.reset}`
          : `${C.red}${chgPlain.padStart(10)}${C.reset}`;
    const wt = `${h.weightPct.toFixed(1)}%`.padStart(8);
    out.push(`  ${C.white}${sym}${C.reset} ${amt} ${pr} ${C.bold}${val}${C.reset} ${chgColored} ${wt}  ${C.dim}[${h.refs.value}]${C.reset}`);
  }
  out.push(line);

  // Linked Headlines & Price Moves Since Headline
  out.push(`${C.bold}${C.white}COINGECKO NEWS & INSIGHTS LINKED TO YOUR HOLDINGS${C.reset}`);
  if (report.matchedHeadlines.length === 0) {
    out.push(`  ${C.gray}No matched headlines in the last 72h for held tokens.${C.reset}`);
  } else {
    for (const mh of report.matchedHeadlines) {
      const heldLabels = mh.matchedHoldings
        .map((m) => `${m.symbol} (${usdCompact(m.valueUsd)})`)
        .join(", ");
      out.push(
        `  ${C.yellow}[${mh.kind.toUpperCase()}]${C.reset} ${C.bold}${mh.title}${C.reset}`
      );
      out.push(
        `     ${C.dim}${mh.source} · ${mh.postedAt} · [${mh.discoveryCallId}] · Touches: ${heldLabels}${C.reset}`
      );
      for (const pm of mh.priceMoves) {
        const sp = asciiSparkline(pm.series, 16);
        out.push(
          `     ${C.cyan}↳ ${pm.symbol}${C.reset} since headline: ${priceFmt(pm.priceThen)} → ${priceFmt(pm.priceNow)} (${pctColor(pm.changePct)})  ${C.cyan}${sp}${C.reset} ${C.dim}[${pm.callId}]${C.reset}`
        );
      }
    }
  }
  out.push(line);

  // Solana Token Safety & DEX Liquidity
  if (report.tokenSafety.length > 0) {
    out.push(`${C.bold}${C.white}SOLANA ONCHAIN TOKEN SAFETY & TOP DEX POOLS${C.reset}`);
    for (const ts of report.tokenSafety) {
      const poolStr = ts.topPoolName
        ? `${ts.topPoolName} (${ts.topPoolDex ?? "dex"}) Liq ${usdCompact(ts.topPoolLiquidityUsd ?? 0)} · 24h Vol ${usdCompact(ts.topPoolVolume24hUsd ?? 0)}`
        : "No top pool returned";
      const gt = ts.gtScore !== null ? `GT ${ts.gtScore}` : "GT n/a";
      const auth = ts.agentRiskFlags.join(", ");
      const refs = [ts.callIds.tokenInfo, ts.callIds.topPools].filter(Boolean).join(",");
      out.push(
        `  ${C.white}${ts.symbol.padEnd(7)}${C.reset} ${gt.padEnd(8)} ${C.dim}|${C.reset} ${poolStr} ${C.dim}|${C.reset} ${auth} ${C.dim}[${refs}]${C.reset}`
      );
    }
    out.push(line);
  }

  // Grounding Verification & Attribution
  const g = report.grounding;
  const gBadge = g?.passed
    ? `${C.brightGreen}${C.bold}PASS${C.reset} (${g.checksRun} checks, ${g.citationsVerified} citations verified)`
    : `${C.red}${C.bold}FAIL${C.reset} (${g?.errors.join("; ")})`;
  out.push(`  Grounding Audit: ${gBadge}`);
  out.push(`  ${C.dim}${report.attribution}${C.reset}`);
  out.push(`  ${C.dim}${report.disclaimer}${C.reset}`);
  out.push("");
  return out.join("\n");
}

export function formatWatchAlert(diff: WatchDiff, report: BriefingReport): string {
  const lines = [
    `${C.cyan}${C.bold}[24/7 WATCH TICK]${C.reset} ${report.generatedAt} | Portfolio ${usd(report.totalValueUsd)}`,
    `  New matched headlines: ${diff.newHeadlines.length} | Significant 24h moves: ${diff.significantMoves.length}`,
  ];
  for (const h of diff.newHeadlines) {
    const pm = h.priceMoves[0];
    lines.push(
      `  ${C.yellow}NEW${C.reset} [${h.source}] ${h.title}${pm ? ` (${pm.symbol} ${pm.changePct >= 0 ? "+" : ""}${pm.changePct}% [${pm.callId}])` : ""}`
    );
  }
  for (const m of diff.significantMoves) {
    lines.push(
      `  ${C.magenta}MOVE${C.reset} ${m.symbol}: ${m.change24hPct >= 0 ? "+" : ""}${m.change24hPct}% (24h), value ${usdCompact(m.valueUsd)} [${m.callId}]`
    );
  }
  return lines.join("\n");
}

export function formatMarkdown(report: BriefingReport): string {
  const lines: string[] = [];
  lines.push(`# Solana Market Briefing — \`${report.walletAddress}\``);
  lines.push("");
  lines.push(
    `- **Generated:** ${report.generatedAt} (${report.durationMs}ms)`
  );
  lines.push(
    `- **API Mode:** ${report.apiMode === "pro" ? "CoinGecko Pro Analyst" : "Free Public Fallback"}`
  );
  lines.push(
    `- **Total Valued Portfolio:** $${report.totalValueUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${report.listedTokensCount} tokens)`
  );
  lines.push(
    `- **Solana RPC Verification:** Slot #${report.solanaRpc.slot.toLocaleString("en-US")} [${report.solanaRpc.callIds.slot}], Native SOL ${report.solanaRpc.nativeSolBalance.toFixed(4)} [${report.solanaRpc.callIds.balance}]`
  );
  lines.push("");
  lines.push("## Executive Summary");
  lines.push("");
  lines.push(report.headlineSummary.text);
  lines.push("");
  for (const b of report.bullets) {
    lines.push(`- ${b.text}`);
  }
  lines.push("");
  lines.push("## Top Holdings");
  lines.push("");
  lines.push("| Symbol | Amount | Price (USD) | Value (USD) | 24h Change | Weight | Call Ref |");
  lines.push("|---|---:|---:|---:|---:|---:|---|");
  for (const h of report.holdings.slice(0, 12)) {
    lines.push(
      `| ${h.symbol} | ${h.amount} | ${priceFmt(h.priceUsd)} | ${usdCompact(h.valueUsd)} | ${h.change24hPct !== null ? `${h.change24hPct >= 0 ? "+" : ""}${h.change24hPct.toFixed(2)}%` : "n/a"} | ${h.weightPct.toFixed(1)}% | \`${h.refs.value}\` |`
    );
  }
  lines.push("");
  lines.push("## News & Insights Linked to Holdings");
  lines.push("");
  for (const mh of report.matchedHeadlines) {
    lines.push(`### ${mh.title}`);
    lines.push(
      `- Source: ${mh.source} (${mh.postedAt}) · Discovery Ref: \`${mh.discoveryCallId}\``
    );
    lines.push(
      `- Affected Holdings: ${mh.matchedHoldings.map((m) => `${m.symbol} (${usdCompact(m.valueUsd)})`).join(", ")}`
    );
    for (const pm of mh.priceMoves) {
      lines.push(
        `- **${pm.symbol}** price since headline: ${priceFmt(pm.priceThen)} -> ${priceFmt(pm.priceNow)} (**${pm.changePct >= 0 ? "+" : ""}${pm.changePct.toFixed(2)}%**) · Ref: \`${pm.callId}\``
      );
    }
    lines.push("");
  }
  lines.push("---");
  lines.push(`*${report.attribution}*`);
  lines.push(`*${report.disclaimer}*`);
  return lines.join("\n");
}
