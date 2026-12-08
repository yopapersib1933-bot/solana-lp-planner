# Superteam submission text (draft — paste after repo + demo video are public)

**Title:** Solana LP Planner — Raydium vs Orca vs Meteora, fees vs impermanent loss, spoof pools filtered out

**Description:**

LP dashboards rank pools by headline APR. That ranking is easy to game: while building
this, live CoinGecko search for SOL/USDC returned a spoof pool claiming $1.64B of reserve
on $188k of volume, plus look-alike-symbol tokens. A new LP following an APR leaderboard
can deposit into the wrong pool entirely.

Solana LP Planner compares the *same pair* across Raydium (AMM + CLMM), Orca Whirlpools
and Meteora (DLMM + DAMM v2) using live CoinGecko onchain data, and answers one decision:
which venue pays you most after impermanent loss, and what could make that estimate wrong?

- DEX ids verified live against CoinGecko's Solana DEX list — never guessed.
- Spoof/sanity filter before ranking: non-canonical mints (canonical decided by traded
  volume + cross-venue presence, not fakeable reserve), look-alike symbols, dust
  reserves, implausible reserve-vs-volume. Filtered pools are shown with reasons.
- Auditable risk score (0–100) with every point explained.
- Fee income vs IL for your deposit, horizon and concentrated range (or full range),
  scenario chart/table from −75% to +200%, fee-tier assumptions labelled and editable
  (the public API does not publish tiers — we say so instead of faking precision).
- 7-day backtest from CoinGecko OHLCV candles, approximation stated in the UI.
- Conservative fee maths: no claimed concentrated-liquidity boost the API can't support.

**CoinGecko API at work:** `/onchain/networks/solana/dexes`,
`/onchain/search/pools` (with token/dex includes for mint-level spoof detection),
`/onchain/networks/solana/pools/{address}/ohlcv/hour`. Key stays server-side;
without a key it falls back to the public GeckoTerminal API so judges can run it
end-to-end from the README with zero installs (Node 18+, zero dependencies).

**Links:** GitHub https://github.com/yopapersib1933-bot/solana-lp-planner · demo video https://github.com/yopapersib1933-bot/solana-lp-planner/blob/main/assets/demo-video.mp4 · live demo https://yopapersib1933-bot.github.io/solana-lp-planner/
