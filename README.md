# Solana LP Planner — Raydium vs Orca vs Meteora

**Which Solana pool actually pays you after impermanent loss — and which pools should you never touch?**

LP dashboards rank by headline APR. That ranking is easy to game: on 7 Dec 2026 the live
CoinGecko search for `SOL USDC` returned a spoof pool claiming **$1.64 billion of reserve
on $188k of volume**, plus look-alike-symbol tokens. This app compares the *same pair*
across Raydium, Orca and Meteora using live CoinGecko onchain data, filters spoof/dust/
broken pools out **before** ranking, and shows fee income vs impermanent loss with every
assumption on the table.

Built for the CoinGecko Long Tail hackathon on Superteam Earn (Trading & Financial Markets track).

## Live demo

**https://yopapersib1933-bot.github.io/solana-lp-planner/** — static build in
[`docs/`](docs/) (GitHub Pages). It calls the public GeckoTerminal API by
CoinGecko directly from the browser, so no API key is exposed; the same
`lib.mjs` spoof filtering, risk scoring and fee/IL maths run client-side.
SOL/USDC loads live by default.

## What it does

- **Head-to-head comparison** — deepest qualifying pool per venue (Raydium AMM/CLMM,
  Orca Whirlpools, Meteora DLMM/DAMM v2) for the same pair, from live CoinGecko data.
- **Spoof & sanity filtering** — same symbol with a non-canonical mint, look-alike
  (non-ASCII) symbols, reserves under $10k, implausible reserve-vs-volume, and broken
  data are removed before ranking and listed with reasons. Canonical mints are decided
  by traded volume and cross-venue presence, *not* reserve (a spoof can fake reserve).
- **Auditable risk score (0–100)** — every point is explained: reserve depth,
  volume/reserve sanity, pool age, 24h move, unique traders.
- **Fees vs impermanent loss** — deposit, horizon, concentrated range (±%) or full
  range, time-in-range, and fee tier (parsed from the pool name when present, otherwise
  a labelled, editable per-venue assumption — the public API does not publish tiers).
  Scenario table + chart from −75% to +200% price moves, with the break-even visible.
- **7-day OHLCV backtest** — enter at the first 4h candle close, fees only on candles
  closing in range. Approximation, labelled as such in the UI.
- **Conservative fee maths** — fee share is estimated from total pool reserve; no
  extra concentrated-liquidity boost is claimed, because active in-range liquidity
  is not in the public API.

## CoinGecko API usage (core, not decoration)

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/dexes` | Verify Raydium/Orca/Meteora DEX ids live (`raydium`, `raydium-clmm`, `orca`, `meteora`, `meteora-damm-v2`) — never guessed |
| `GET /onchain/search/pools?query=…&network=solana&include=base_token,quote_token,dex` | Same-pair pools across venues, reserves, volume, traders, token mints for spoof detection |
| `GET /onchain/networks/solana/pools/{address}/ohlcv/hour?aggregate=4&limit=42` | 7-day backtest candles |

The API key is used **server-side only** and never reaches the browser.
Without a key, the server falls back to the public GeckoTerminal API
(CoinGecko's onchain product), so the app runs end-to-end for anyone.

## Run it

Requires Node.js 18+. Zero dependencies — nothing to install.

```bash
# Option A: with a CoinGecko API key (Analyst/Pro or Demo)
COINGECKO_API_KEY=your_key_here node server.mjs
# Demo-plan keys: COINGECKO_PLAN=demo COINGECKO_API_KEY=your_key_here node server.mjs
# Or keep the key in a file outside the repo:
COINGECKO_API_KEY_FILE=/path/to/key.txt node server.mjs

# Option B: no key (public GeckoTerminal API)
node server.mjs
```

Open http://localhost:4173 — SOL/USDC loads live by default. Try the presets
(SOL/USDT, WBTC/SOL, JitoSOL/SOL, BONK/SOL, WIF/SOL) or search any pair.

## Test

```bash
node --test
```

Covers fee-tier parsing, spoof/canonical-mint filtering (including the live
$1.64B-reserve spoof as a regression test), exact-pair matching, fee-share maths,
full-range and concentrated IL against known values, and the backtest.

## Structure

```
server.mjs        Zero-dependency Node server; CoinGecko proxy + cache, key server-side
lib.mjs           Pure core: normalisation, spoof filters, risk score, IL/fee maths, backtest
public/           Vanilla JS/CSS UI (imports lib.mjs — same maths in browser and tests)
test/lib.test.mjs node:test suite
```

## Honest limitations

- Fee tiers are not in the public CoinGecko API. Defaults are starting assumptions
  per venue, labelled in the UI and editable; fee APR scales linearly with the tier.
- Fee share uses total reserve (conservative). Real concentrated-liquidity earnings
  depend on active in-range liquidity, which the public API does not expose.
- The backtest holds reserve/fee tier at today's values and checks range on candle
  closes, not intra-candle paths.
- Estimates only, not financial advice. Verify the pool address on-chain before depositing.

Data by [CoinGecko](https://www.coingecko.com/en/api) / [GeckoTerminal](https://www.geckoterminal.com).
