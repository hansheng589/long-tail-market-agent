import type { ResponseCache } from "./cache.js";
import type { CallLedger } from "./ledger.js";
import type { RpcTokenPreview } from "./types.js";

const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const BASE58_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(address: string): boolean {
  return BASE58_REGEX.test(address.trim());
}

export interface SolanaRpcOptions {
  rpcUrl: string;
  ledger: CallLedger;
  cache: ResponseCache;
  bypassCache?: boolean;
}

interface JsonRpcResponse<T> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: { code: number; message: string };
}

interface TokenAccountInfo {
  account?: {
    data?: {
      parsed?: {
        info?: {
          mint?: string;
          tokenAmount?: {
            uiAmount?: number | null;
            decimals?: number;
          };
        };
      };
    };
  };
}

/**
 * Strictly read-only Solana JSON-RPC client. Never holds private keys or sends transactions.
 */
export class SolanaRpcClient {
  private readonly rpcUrl: string;
  private readonly ledger: CallLedger;
  private readonly cache: ResponseCache;
  private readonly bypassCache: boolean;

  constructor(opts: SolanaRpcOptions) {
    this.rpcUrl = opts.rpcUrl;
    this.ledger = opts.ledger;
    this.cache = opts.cache;
    this.bypassCache = Boolean(opts.bypassCache);
  }

  private async rpcCall<T>(
    method: string,
    params: unknown[],
    xrayGroup: string,
    summarize: (res: T) => string,
    trim: (res: T) => unknown
  ): Promise<{ callId: string; result: T }> {
    const cacheParams = { method, paramsJson: JSON.stringify(params) };
    if (!this.bypassCache) {
      const hit = await this.cache.get<T>("solana-rpc", method, cacheParams);
      if (hit !== null) {
        const rec = this.ledger.record({
          source: "solana-rpc",
          method: "POST",
          endpoint: method,
          params: { rpcMethod: method },
          status: 200,
          latencyMs: 0,
          cached: true,
          xrayGroup,
          summary: summarize(hit),
          rawTrimmed: trim(hit),
        });
        return { callId: rec.id, result: hit };
      }
    }

    const t0 = performance.now();
    const res = await fetch(this.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(20_000),
    });
    const latencyMs = performance.now() - t0;

    if (!res.ok) {
      const text = (await res.text()).slice(0, 200);
      const rec = this.ledger.record({
        source: "solana-rpc",
        method: "POST",
        endpoint: method,
        params: { rpcMethod: method },
        status: res.status,
        latencyMs,
        cached: false,
        xrayGroup,
        summary: `Solana RPC HTTP ${res.status}`,
        rawTrimmed: { error: text },
      });
      throw new Error(`Solana RPC ${method} failed (HTTP ${res.status}, ${rec.id}): ${text}`);
    }

    const payload = (await res.json()) as JsonRpcResponse<T>;
    if (payload.error || payload.result === undefined) {
      const msg = payload.error?.message ?? "Missing RPC result";
      const rec = this.ledger.record({
        source: "solana-rpc",
        method: "POST",
        endpoint: method,
        params: { rpcMethod: method },
        status: 502,
        latencyMs,
        cached: false,
        xrayGroup,
        summary: `Solana RPC error: ${msg}`,
        rawTrimmed: payload.error ?? null,
      });
      throw new Error(`Solana RPC ${method} error (${rec.id}): ${msg}`);
    }

    await this.cache.set("solana-rpc", method, cacheParams, payload.result, 60);

    const rec = this.ledger.record({
      source: "solana-rpc",
      method: "POST",
      endpoint: method,
      params: { rpcMethod: method },
      status: 200,
      latencyMs,
      cached: false,
      xrayGroup,
      summary: summarize(payload.result),
      rawTrimmed: trim(payload.result),
    });
    return { callId: rec.id, result: payload.result };
  }

  async getSlot(): Promise<{ callId: string; slot: number }> {
    const { callId, result } = await this.rpcCall<number>(
      "getSlot",
      [{ commitment: "confirmed" }],
      "solana",
      (slot) => `Mainnet slot #${slot.toLocaleString("en-US")}`,
      (slot) => ({ slot })
    );
    return { callId, slot: result };
  }

  async getBalanceSol(address: string): Promise<{ callId: string; sol: number }> {
    const { callId, result } = await this.rpcCall<{ value: number }>(
      "getBalance",
      [address, { commitment: "confirmed" }],
      "solana",
      (r) => `Native SOL: ${(r.value / 1e9).toFixed(4)} SOL`,
      (r) => ({ lamports: r.value, sol: Math.round((r.value / 1e9) * 1e6) / 1e6 })
    );
    return { callId, sol: result.value / 1e9 };
  }

  async getTokenAccounts(
    address: string,
    programType: "spl-token" | "token-2022"
  ): Promise<{ callId: string; totalAccounts: number; nonZeroTokens: RpcTokenPreview[] }> {
    const programId =
      programType === "spl-token" ? SPL_TOKEN_PROGRAM : TOKEN_2022_PROGRAM;

    const extractNonZero = (r: { value: TokenAccountInfo[] }): RpcTokenPreview[] => {
      const out: RpcTokenPreview[] = [];
      for (const item of r.value ?? []) {
        const info = item.account?.data?.parsed?.info;
        const ui = info?.tokenAmount?.uiAmount ?? 0;
        const mint = info?.mint ?? "";
        if (mint && ui && ui > 0) {
          out.push({
            mint,
            program: programType,
            amountUi: ui,
            decimals: info?.tokenAmount?.decimals ?? 0,
          });
        }
      }
      return out;
    };

    const { callId, result } = await this.rpcCall<{ value: TokenAccountInfo[] }>(
      "getTokenAccountsByOwner",
      [address, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
      "solana",
      (r) => {
        const nz = extractNonZero(r);
        return `${programType}: ${nz.length} non-zero / ${(r.value ?? []).length} total accounts`;
      },
      (r) => {
        const nz = extractNonZero(r);
        return {
          program: programType,
          totalAccounts: (r.value ?? []).length,
          nonZeroCount: nz.length,
          sampleMints: nz.slice(0, 10),
        };
      }
    );

    const nonZeroTokens = extractNonZero(result);
    return {
      callId,
      totalAccounts: (result.value ?? []).length,
      nonZeroTokens,
    };
  }
}
