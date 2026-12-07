import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { runBriefing } from "./agent.js";
import { formatMarkdown, formatTerminalBriefing, formatWatchAlert } from "./format.js";
import { startDashboardServer } from "./server.js";
import {
  diffBriefing,
  loadWatchState,
  nextWatchState,
  postWebhook,
  saveWatchState,
} from "./state.js";
import type { BriefingReport } from "./types.js";
import { verifyBriefingGrounding } from "./verify-grounding.js";

const DEFAULT_WALLET = "AVPKzX2QZ8E23SWR728yhMTnnqr9UjAZdgemfaE3qHg5";
const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";

function parseArgs(argv: string[]) {
  const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : "brief";
  const rest = argv[0] === command ? argv.slice(1) : argv;
  let wallet = process.env.WALLET_ADDRESS?.trim() || DEFAULT_WALLET;
  let noCache = false;
  let jsonOut = false;
  let mdOut = false;
  let once = false;

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--wallet" && rest[i + 1]) {
      wallet = rest[++i].trim();
    } else if (arg === "--no-cache") {
      noCache = true;
    } else if (arg === "--json") {
      jsonOut = true;
    } else if (arg === "--md") {
      mdOut = true;
    } else if (arg === "--once") {
      once = true;
    }
  }

  return { command, wallet, noCache, jsonOut, mdOut, once };
}

async function main() {
  const { command, wallet, noCache, jsonOut, mdOut, once } = parseArgs(
    process.argv.slice(2)
  );
  const coingeckoApiKey = process.env.COINGECKO_API_KEY?.trim() || "";
  const solanaRpcUrl = process.env.SOLANA_RPC_URL?.trim() || DEFAULT_RPC;
  const cacheTtlSeconds = Number(process.env.CACHE_TTL_SECONDS || 120);
  const watchIntervalMin = Math.max(
    1,
    Number(process.env.WATCH_INTERVAL_MINUTES || 30)
  );
  const alertMovePct = Number(process.env.ALERT_MOVE_PCT || 5);
  const webhookUrl = process.env.WEBHOOK_URL?.trim() || "";
  const port = Number(process.env.PORT || 3456);

  if (command === "brief") {
    const report = await runBriefing({
      walletAddress: wallet,
      coingeckoApiKey,
      solanaRpcUrl,
      cacheTtlSeconds,
      bypassCache: noCache,
    });
    if (jsonOut) {
      console.log(JSON.stringify(report, null, 2));
    } else if (mdOut) {
      console.log(formatMarkdown(report));
    } else {
      console.log(formatTerminalBriefing(report));
    }
    if (!report.grounding?.passed) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "verify") {
    const latestPath = path.resolve("data/runs/latest.json");
    const raw = await readFile(latestPath, "utf8");
    const report = JSON.parse(raw) as BriefingReport;
    const result = verifyBriefingGrounding(report);
    console.log(
      `Grounding Verification (${latestPath}): ${result.passed ? "PASS" : "FAIL"}`
    );
    console.log(
      `  Checks run: ${result.checksRun} | Citations verified: ${result.citationsVerified} | Calls in ledger: ${report.calls.length}`
    );
    if (!result.passed) {
      for (const err of result.errors) console.error(`  - ERROR: ${err}`);
      process.exitCode = 1;
    }
    return;
  }

  if (command === "watch") {
    const statePath = path.resolve("data/state.json");
    const runTick = async () => {
      const prevState = await loadWatchState(statePath, wallet);
      const report = await runBriefing({
        walletAddress: wallet,
        coingeckoApiKey,
        solanaRpcUrl,
        cacheTtlSeconds,
        bypassCache: noCache,
      });
      const diff = diffBriefing(report, prevState, alertMovePct);
      console.log(formatTerminalBriefing(report));
      console.log(formatWatchAlert(diff, report));
      if (diff.shouldNotify && webhookUrl) {
        const ok = await postWebhook(webhookUrl, report, diff);
        console.log(`Webhook dispatch: ${ok ? "delivered" : "failed"}`);
      }
      await saveWatchState(statePath, nextWatchState(report, prevState));
    };

    await runTick();
    if (once) return;

    console.log(
      `24/7 watch active: polling every ${watchIntervalMin} minute(s) for wallet ${wallet}...`
    );
    setInterval(() => {
      runTick().catch((err) => {
        console.error("[watch error]", err instanceof Error ? err.message : err);
      });
    }, watchIntervalMin * 60_000);
    return;
  }

  if (command === "serve") {
    startDashboardServer({
      port,
      walletAddress: wallet,
      coingeckoApiKey,
      solanaRpcUrl,
      cacheTtlSeconds,
    });
    console.log(
      `Long Tail Market Agent Dashboard running at http://127.0.0.1:${port}`
    );
    console.log(
      `Watching Solana wallet: ${wallet} (mode: ${coingeckoApiKey ? "CoinGecko Pro Analyst" : "Free Public Fallback"})`
    );
    return;
  }

  console.error(`Unknown command: ${command}. Use: brief | watch | verify | serve`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error("Fatal error:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
