import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runBriefing } from "./agent.js";
import type { BriefingReport } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

export interface ServerConfig {
  port: number;
  walletAddress: string;
  coingeckoApiKey?: string;
  solanaRpcUrl: string;
  cacheTtlSeconds: number;
}

async function loadLatestBriefing(runsDir: string): Promise<BriefingReport | null> {
  try {
    const raw = await readFile(path.join(runsDir, "latest.json"), "utf8");
    return JSON.parse(raw) as BriefingReport;
  } catch {
    return null;
  }
}

export function startDashboardServer(config: ServerConfig): http.Server {
  const runsDir = path.join(PROJECT_ROOT, "data/runs");
  const cacheDir = path.join(PROJECT_ROOT, "data/cache");
  const publicDir = path.join(PROJECT_ROOT, "public");
  let inflightRefresh: Promise<BriefingReport> | null = null;

  const triggerRefresh = (bypassCache: boolean, walletOverride?: string) => {
    if (!inflightRefresh) {
      inflightRefresh = runBriefing({
        walletAddress: walletOverride?.trim() || config.walletAddress,
        coingeckoApiKey: config.coingeckoApiKey,
        solanaRpcUrl: config.solanaRpcUrl,
        cacheDir,
        runsDir,
        cacheTtlSeconds: config.cacheTtlSeconds,
        bypassCache,
      }).finally(() => {
        inflightRefresh = null;
      });
    }
    return inflightRefresh;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${config.port}`);

    try {
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        const html = await readFile(path.join(publicDir, "index.html"), "utf8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, mode: config.coingeckoApiKey ? "pro" : "free-public" }));
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/briefing") {
        const forceRefresh = url.searchParams.get("refresh") === "1";
        let report = forceRefresh ? null : await loadLatestBriefing(runsDir);
        if (!report) {
          report = await triggerRefresh(forceRefresh);
        }
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(report));
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/refresh") {
        const chunks: Buffer[] = [];
        for await (const ch of req) chunks.push(ch as Buffer);
        let walletOverride: string | undefined;
        if (chunks.length > 0) {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              walletAddress?: string;
            };
            walletOverride = parsed.walletAddress;
          } catch {
            // ignore bad JSON
          }
        }
        const report = await triggerRefresh(true, walletOverride);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(report));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : "Internal server error",
        })
      );
    }
  });

  server.listen(config.port, "127.0.0.1");
  return server;
}
