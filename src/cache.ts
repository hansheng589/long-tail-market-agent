import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

interface CacheEnvelope<T> {
  createdAtMs: number;
  ttlSeconds: number;
  data: T;
}

/**
 * Disk + in-memory TTL cache for CoinGecko & Solana RPC responses.
 * Keys are SHA-256 digests of (namespace, endpoint, sortedParams) — never stores API keys.
 */
export class ResponseCache {
  private readonly dir: string;
  private readonly defaultTtlSeconds: number;
  private readonly memory = new Map<string, CacheEnvelope<unknown>>();

  constructor(dir: string, defaultTtlSeconds = 120) {
    this.dir = dir;
    this.defaultTtlSeconds = Math.max(0, defaultTtlSeconds);
  }

  private keyFor(
    namespace: string,
    endpoint: string,
    params: Record<string, string | number | boolean | undefined>
  ): string {
    const sorted = Object.entries(params)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    const raw = JSON.stringify({ namespace, endpoint, params: sorted });
    return createHash("sha256").update(raw).digest("hex");
  }

  async get<T>(
    namespace: string,
    endpoint: string,
    params: Record<string, string | number | boolean | undefined>
  ): Promise<T | null> {
    if (this.defaultTtlSeconds <= 0) return null;
    const key = this.keyFor(namespace, endpoint, params);
    const now = Date.now();

    const mem = this.memory.get(key);
    if (mem && now - mem.createdAtMs < mem.ttlSeconds * 1000) {
      return mem.data as T;
    }

    const filePath = path.join(this.dir, `${key}.json`);
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as CacheEnvelope<T>;
      if (now - parsed.createdAtMs < parsed.ttlSeconds * 1000) {
        this.memory.set(key, parsed);
        return parsed.data;
      }
    } catch {
      // Cache miss or unreadable
    }
    return null;
  }

  async set<T>(
    namespace: string,
    endpoint: string,
    params: Record<string, string | number | boolean | undefined>,
    data: T,
    ttlSeconds = this.defaultTtlSeconds
  ): Promise<void> {
    if (ttlSeconds <= 0) return;
    const key = this.keyFor(namespace, endpoint, params);
    const envelope: CacheEnvelope<T> = {
      createdAtMs: Date.now(),
      ttlSeconds,
      data,
    };
    this.memory.set(key, envelope);
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(
        path.join(this.dir, `${key}.json`),
        JSON.stringify(envelope),
        "utf8"
      );
    } catch {
      // Non-fatal if cache dir cannot be written
    }
  }
}
