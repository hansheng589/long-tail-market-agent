import type { ApiSource, CallRecord } from "./types.js";

const SECRET_PARAM_KEYS = new Set([
  "x_cg_pro_api_key",
  "x_cg_demo_api_key",
  "api_key",
  "apikey",
  "token",
  "secret",
]);

/**
 * Strips any potential secret parameter keys or `CG-...` tokens from recorded call metadata.
 */
export function sanitizeString(value: string): string {
  return value.replace(/CG-[A-Za-z0-9_-]{8,}/g, "[REDACTED_KEY]");
}

export function sanitizeParams(
  params: Record<string, string | number | boolean | undefined>
): Record<string, string | number | boolean> {
  const clean: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    if (SECRET_PARAM_KEYS.has(k.toLowerCase())) continue;
    clean[k] = typeof v === "string" ? sanitizeString(v) : v;
  }
  return clean;
}

/**
 * Immutable ledger of every external CoinGecko and Solana RPC call made during a briefing run.
 */
export class CallLedger {
  private cgCounter = 0;
  private solCounter = 0;
  private records: CallRecord[] = [];

  record(entry: {
    source: ApiSource;
    method: string;
    endpoint: string;
    params?: Record<string, string | number | boolean | undefined>;
    status: number;
    latencyMs: number;
    cached: boolean;
    xrayGroup: string;
    summary: string;
    rawTrimmed: unknown;
  }): CallRecord {
    const id =
      entry.source === "coingecko"
        ? `cg${++this.cgCounter}`
        : `sol${++this.solCounter}`;

    const rec: CallRecord = {
      id,
      source: entry.source,
      method: entry.method,
      endpoint: sanitizeString(entry.endpoint),
      params: sanitizeParams(entry.params ?? {}),
      status: entry.status,
      latencyMs: Math.round(entry.latencyMs),
      cached: entry.cached,
      timestamp: new Date().toISOString(),
      xrayGroup: entry.xrayGroup,
      summary: sanitizeString(entry.summary),
      rawTrimmed: entry.rawTrimmed,
    };
    this.records.push(rec);
    return rec;
  }

  getAll(): CallRecord[] {
    return [...this.records];
  }

  getById(id: string): CallRecord | undefined {
    return this.records.find((r) => r.id === id);
  }

  hasId(id: string): boolean {
    return this.records.some((r) => r.id === id);
  }
}

/**
 * Formats an inline citation tag like `[cg1]` or `[cg1,cg4]` and collects unique IDs.
 */
export function citeIds(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((x): x is string => Boolean(x && x.trim())))];
}

export function formatCite(ids: Array<string | null | undefined>, text: string): string {
  const unique = citeIds(ids);
  return unique.length > 0 ? `${text} [${unique.join(",")}]` : text;
}
