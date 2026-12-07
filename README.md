# Long Tail 24/7 Solana Market Agent

An autonomous, strictly grounded **24/7 market briefing agent** for Solana wallets built for the **Long Tail Hackathon (AI Agents Track — Superteam Earn x CoinGecko)**.

It monitors any public Solana wallet address (read-only, `$0` spent, zero private keys), matches live **CoinGecko News & Insights** to the wallet's held tokens via `related_coin_ids`, computes the exact **price move since each headline was published**, audits **Solana DEX liquidity and mint/freeze authority safety**, cross-checks holdings against **live Solana Mainnet RPC**, and enforces **100% Call-ID Grounding** so no number or claim is ever invented.

---

## Screenshots

### 1. Grounded Briefing & 24h Portfolio Trajectory
![Dashboard Overview](docs/screenshots/dashboard-overview.png)

### 2. CoinGecko News & Insights Linked to Holdings (Price Move Since Headline)
![Headline Impact](docs/screenshots/headline-impact.png)

### 3. Interactive API Call X-Ray Provenance Drawer
![API Call X-Ray](docs/screenshots/xray-provenance.png)

---

## Quick Start (Run From Scratch)

### Prerequisites
- **Node.js 22+** and **npm**
- *(Optional)* A **CoinGecko Analyst / Pro API key** (free for Long Tail hackathon builders). The agent **also works without a key** using the free public CoinGecko API fallback + Solana Mainnet RPC.

### 1. Clone & Install
```bash
git clone https://github.com/hansheng589/long-tail-market-agent.git
cd long-tail-market-agent
npm install
```

### 2. Configure Environment (`.env`)
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```
Edit `.env`:
- `COINGECKO_API_KEY=` — paste your CoinGecko Analyst/Pro key (or leave empty to run in free public API fallback mode). **Never commit `.env`.**
- `WALLET_ADDRESS=` — any public Solana base58 address (defaults to the Long Tail Builder Kit public example wallet `AVPKzX2QZ8E23SWR728yhMTnnqr9UjAZdgemfaE3qHg5`). **Public address only — never enter or store a private key.**
- `SOLANA_RPC_URL=` — defaults to `https://api.mainnet-beta.solana.com`.

### 3. Run the Agent
```bash
# 1. Generate a live grounded terminal briefing (saves JSON + Markdown to data/runs/)
npm run brief

# Bypass TTL cache for completely fresh live calls:
npm run brief -- --no-cache

# Query any other public Solana wallet on demand:
npm run brief -- --wallet <SOLANA_PUBLIC_ADDRESS>

# 2. Run programmatic grounding audit on data/runs/latest.json
npm run verify

# 3. Run 24/7 watch mode (single tick or continuous daemon with deduplicated alerts)
npm run watch -- --once
npm run watch

# 4. Launch the interactive local dashboard + API X-Ray drawer (http://127.0.0.1:3456)
npm run serve

# 5. Run TypeScript build and unit tests
npm run build
npm test
```

---

## `.env.example` Reference

```env
# CoinGecko API key (Analyst / Pro key unlocks pro-api.coingecko.com endpoints:
# wallet balances, PnL, /news, /insights, /coins/top_gainers_losers).
# Leave empty to run in free public API fallback mode.
# Never commit .env!
COINGECKO_API_KEY=

# Public Solana wallet address to monitor (read-only, NO private key ever needed).
# Default is the public example Solana wallet from the Long Tail Builder Kit.
WALLET_ADDRESS=AVPKzX2QZ8E23SWR728yhMTnnqr9UjAZdgemfaE3qHg5

# Public Solana mainnet RPC endpoint (read-only).
SOLANA_RPC_URL=https://api.mainnet-beta.solana.com

# 24/7 watch settings
WATCH_INTERVAL_MINUTES=30
ALERT_MOVE_PCT=5
CACHE_TTL_SECONDS=120

# Optional webhook (Slack / Discord / generic JSON POST) for new-headline alerts
WEBHOOK_URL=

# Local dashboard port
PORT=3456
```

---

## How CoinGecko API Is Used

CoinGecko API data drives every valuation, headline match, historical price-since-headline calculation, and Solana token safety check. All requests run server-side through [`src/coingecko.ts`](src/coingecko.ts) with request pacing, automatic HTTP 429 retry/backoff, and SHA-256 disk+memory TTL caching ([`src/cache.ts`](src/cache.ts)).

| Capability | CoinGecko Endpoint | Mode |
|---|---|---|
| Valued Solana wallet holdings (top 100 >= $1) | `GET /onchain/wallets/{address}/balances?networks=solana` | Pro / Analyst |
| Wallet realized & unrealized PnL | `GET /onchain/wallets/{address}/pnl?networks=solana` | Pro / Analyst |
| Crypto news & coin-specific headlines | `GET /news` (`coin_id` filter for top holdings) | Pro / Analyst |
| Short-form market insights | `GET /insights` | Pro / Analyst |
| Top 24h gainers & losers (top 1,000 coins) | `GET /coins/top_gainers_losers` | Pro / Analyst |
| Solana token safety (GT Score, mint/freeze authority, holders) | `GET /onchain/networks/solana/tokens/{address}/info` | All |
| Solana top DEX pools & liquidity | `GET /onchain/networks/solana/tokens/{address}?include=top_pools` | All |
| Trending Solana DEX pools | `GET /onchain/networks/solana/trending_pools` | All |
| Exact price move since headline `posted_at` | `GET /coins/{id}/market_chart/range` | All |
| 24h portfolio trajectory reconstruction | `GET /coins/{id}/market_chart?days=1` | All |
| Global market cap, volume & dominance | `GET /global` | All |
| Trending search coins | `GET /search/trending` | All |
| Free-mode SPL token & SOL pricing fallback | `GET /simple/price`, `GET /simple/token_price/solana` | Free Public |

### Strict Call-ID Grounding & Verification
- Every CoinGecko and Solana RPC call is logged into [`src/ledger.ts`](src/ledger.ts) with an immutable ID (`cg1`, `cg2`, ..., `sol1`, `sol2`, ...).
- Every numeric figure in the terminal briefing, Markdown report, and dashboard cites its exact source call ID(s).
- `npm run verify` ([`src/verify-grounding.ts`](src/verify-grounding.ts)) programmatically audits `data/runs/latest.json` to confirm 100% of cited IDs exist in the call ledger, succeeded with HTTP 200, and match the raw API payloads.

---

## How Solana Is Used

This agent uses **live, read-only Solana onchain data** with zero signing, zero private keys, and `$0` spent:

1. **Direct Solana Mainnet JSON-RPC Verification ([`src/solana-rpc.ts`](src/solana-rpc.ts))**:
   - `getSlot` — verifies current confirmed Solana Mainnet slot height.
   - `getBalance` — reads native SOL lamports directly from Mainnet and cross-checks CoinGecko's SOL holding.
   - `getTokenAccountsByOwner` — queries both the SPL Token Program (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`) and Token-2022 Program (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`) to count active token accounts and discover mints (also powering free-mode pricing fallback when `COINGECKO_API_KEY` is empty).
2. **CoinGecko Solana Onchain Intelligence**:
   - Evaluates Solana wallet holdings & PnL (`networks=solana`).
   - Audits top SPL holdings for `mint_authority`, `freeze_authority`, holder concentration (`top_10`), GT Score, and top Solana DEX pool liquidity/24h volume across Raydium, Orca, Meteora, and PumpSwap.
   - Tracks trending Solana DEX pools via `/onchain/networks/solana/trending_pools`.

---

## 24/7 Autonomous Operation

- **Local Daemon**: Run `npm run watch` to poll every `WATCH_INTERVAL_MINUTES` (default `30`). Seen headline URLs are persisted in `data/state.json` ([`src/state.ts`](src/state.ts)) so only **newly published** headlines touching wallet holdings or moves exceeding `ALERT_MOVE_PCT` trigger alerts (and optional `WEBHOOK_URL` posts).
- **GitHub Actions Cron**: [`.github/workflows/market-agent.yml`](.github/workflows/market-agent.yml) runs `npm run watch -- --once --no-cache` and `npm run verify` on an hourly schedule (`0 * * * *`) using GitHub repository secrets.

---

## Attribution & Disclaimer

- **Attribution**: Data powered by [CoinGecko API](https://www.coingecko.com/en/api) and Solana Mainnet JSON-RPC.
- **Disclaimer**: Agent-computed summaries, risk flags (such as authority or concentration checks), and portfolio-vs-market spread calculations are generated locally by this software and are **not** CoinGecko API fields. All outputs are informational only and **not financial advice**.
