// Pure, testable core: pool normalisation, spoof/sanity filters, risk score,
// fee-vs-impermanent-loss maths and an OHLCV backtest approximation.
// No network, no secrets in this file. Imported by both server and browser.

// DEX ids verified live against CoinGecko /onchain/networks/solana/dexes
// (2026-12-07). Variants are grouped into the three families users compare.
// meteora-dbc (bonding curve) is deliberately excluded: it is not an LP pool
// you provide ranged liquidity to in the same sense.
export const DEX_FAMILIES = {
  "raydium": "Raydium",
  "raydium-clmm": "Raydium",
  "orca": "Orca",
  "meteora": "Meteora",
  "meteora-damm-v2": "Meteora",
};
export const DEX_LABELS = {
  "raydium": "Raydium AMM",
  "raydium-clmm": "Raydium CLMM",
  "orca": "Orca Whirlpools",
  "meteora": "Meteora DLMM",
  "meteora-damm-v2": "Meteora DAMM v2",
};

// Starting fee-tier assumptions per venue when the pool name does not carry
// a tier. The public CoinGecko API does not publish fee tiers, so these are
// labelled as assumptions in the UI and are user-editable; fee APR scales
// linearly with the tier. Raydium AMM's standard 0.25% is well known;
// concentrated venues run far lower tiers on major pairs.
export const DEFAULT_FEE_TIER_PCT = {
  "raydium": 0.25,
  "raydium-clmm": 0.05,
  "orca": 0.05,
  "meteora": 0.10,
  "meteora-damm-v2": 0.25,
};

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function parseFeeTierPct(name) {
  // Some pool names carry the tier, e.g. "SOL / USDT 0.01%".
  const m = String(name || "").match(/(\d+(?:\.\d+)?)\s*%/);
  if (!m) return null;
  const v = Number(m[1]);
  return v > 0 && v <= 10 ? v : null;
}

export function normalizePool(raw, includedById) {
  const a = raw?.attributes || {};
  const rel = raw?.relationships || {};
  const dexId = rel.dex?.data?.id || null;
  const base = includedById?.[rel.base_token?.data?.id]?.attributes || {};
  const quote = includedById?.[rel.quote_token?.data?.id]?.attributes || {};
  const tx = a.transactions?.h24 || {};
  return {
    id: raw?.id || null,
    address: a.address || null,
    name: a.name || "Unknown pool",
    dexId,
    dexLabel: DEX_LABELS[dexId] || dexId,
    family: DEX_FAMILIES[dexId] || null,
    baseSymbol: base.symbol || null,
    quoteSymbol: quote.symbol || null,
    baseMint: base.address || null,
    quoteMint: quote.address || null,
    priceUsd: num(a.base_token_price_usd),
    reserveUsd: num(a.reserve_in_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    volume6hUsd: num(a.volume_usd?.h6),
    priceChange24hPct: num(a.price_change_percentage?.h24),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    createdAt: a.pool_created_at || null,
    traders24h: num(tx.unique_traders),
    buys24h: num(tx.buys),
    sells24h: num(tx.sells),
    feeTierPctFromName: parseFeeTierPct(a.name),
  };
}

// Canonical mint per symbol, decided by traded volume and cross-venue
// presence — NOT by reserve. Live data (2026-12-07) contains a spoof
// "SOL/USDC" pool claiming $1.64B reserve on $188k volume; reserve-weighted
// canonicalisation would crown the spoof and filter out every real pool.
// A pool reusing a known symbol with a different mint is the classic spoof
// pattern and must never be recommended.
export function canonicalMints(pools) {
  const tally = {}; // symbol -> mint -> {volume, families:Set, pools}
  for (const p of pools) {
    for (const [symbol, mint] of [[p.baseSymbol, p.baseMint], [p.quoteSymbol, p.quoteMint]]) {
      if (!symbol || !mint) continue;
      tally[symbol] ??= {};
      const t = tally[symbol][mint] ??= { volume: 0, families: new Set(), pools: 0 };
      t.volume += p.volume24hUsd || 0;
      if (p.family) t.families.add(p.family);
      t.pools += 1;
    }
  }
  const out = {};
  for (const [symbol, mints] of Object.entries(tally)) {
    out[symbol] = Object.entries(mints).sort((a, b) =>
      b[1].families.size - a[1].families.size ||
      b[1].volume - a[1].volume ||
      b[1].pools - a[1].pools)[0][0];
  }
  return out;
}

// CoinGecko pool search is fuzzy ("BONK SOL" also returns PONKE/SOL).
// A pair comparison must compare the same pair, so exact symbol matches win;
// fuzzy results are only a fallback when nothing exact exists.
export function matchesQuery(pool, query) {
  const tokens = String(query || "").toUpperCase().split(/[\s/]+/).filter(Boolean);
  if (!tokens.length) return true;
  const symbols = [pool.baseSymbol, pool.quoteSymbol].map((s) => String(s || "").toUpperCase());
  return tokens.every((t) => symbols.includes(t));
}

const CONFUSABLE = /[^\x00-\x7F]/; // e.g. Cyrillic look-alikes of USDT/SOL

export function assessPool(pool, canonical = {}, now = Date.now()) {
  const flags = [];
  const reasons = [];
  let excluded = false;

  if (!pool.family) { excluded = true; flags.push("outside Raydium/Orca/Meteora"); }
  if (!pool.address || !pool.baseMint || !pool.quoteMint) { excluded = true; flags.push("missing pool/token address"); }
  if (CONFUSABLE.test(pool.baseSymbol || "") || CONFUSABLE.test(pool.quoteSymbol || "")) {
    excluded = true; flags.push("look-alike (non-ASCII) token symbol — spoof suspect");
  }
  for (const [symbol, mint] of [[pool.baseSymbol, pool.baseMint], [pool.quoteSymbol, pool.quoteMint]]) {
    if (symbol && mint && canonical[symbol] && canonical[symbol] !== mint) {
      excluded = true; flags.push(`symbol ${symbol} with non-canonical mint — spoof suspect`);
    }
  }
  if (!(pool.reserveUsd > 0)) { excluded = true; flags.push("no reported reserve"); }
  else if (pool.reserveUsd < 10_000) { excluded = true; flags.push(`reserve $${Math.round(pool.reserveUsd).toLocaleString()} below $10k floor`); }
  if (!(pool.priceUsd > 0)) { excluded = true; flags.push("no valid price"); }
  if (pool.volume24hUsd == null || pool.volume24hUsd < 0) { excluded = true; flags.push("no valid 24h volume"); }

  const volReserve = pool.reserveUsd > 0 && pool.volume24hUsd != null
    ? pool.volume24hUsd / pool.reserveUsd : null;
  if (volReserve != null && volReserve > 50) flags.push(`24h volume is ${volReserve.toFixed(0)}x reserve — wash-trading / bad-data suspect`);
  if (volReserve != null && volReserve < 0.001 && pool.reserveUsd > 1_000_000) {
    excluded = true;
    flags.push(`reserve $${Math.round(pool.reserveUsd).toLocaleString()} on only $${Math.round(pool.volume24hUsd).toLocaleString()} volume — implausible reserve, spoof/bad-data suspect`);
  }
  if (pool.priceChange24hPct != null && Math.abs(pool.priceChange24hPct) > 200) {
    flags.push(`24h price move ${pool.priceChange24hPct.toFixed(0)}% — extreme volatility`);
  }
  if (pool.fdvUsd && pool.reserveUsd && pool.fdvUsd / pool.reserveUsd > 100_000) {
    flags.push("FDV is >100,000x reserve — valuation not backed by liquidity");
  }

  // Auditable risk score, 0 (safest) .. 100 (riskiest). Every point is explained.
  let risk = 0;
  const add = (points, why) => { risk += points; reasons.push(`+${points} ${why}`); };
  const reserve = pool.reserveUsd || 0;
  if (reserve < 50_000) add(30, "reserve under $50k");
  else if (reserve < 250_000) add(20, "reserve under $250k");
  else if (reserve < 1_000_000) add(10, "reserve under $1M");
  else reasons.push("+0 reserve at least $1M");

  if (volReserve == null) add(15, "volume/reserve unknown");
  else if (volReserve > 20) add(25, `volume/reserve ${volReserve.toFixed(1)}x is implausibly hot`);
  else if (volReserve > 8) add(15, `volume/reserve ${volReserve.toFixed(1)}x is very hot`);
  else if (volReserve > 3) add(8, `volume/reserve ${volReserve.toFixed(1)}x is active`);
  else if (volReserve < 0.05) add(10, "almost no trading vs reserve — fees likely thin");
  else reasons.push(`+0 volume/reserve ${volReserve.toFixed(2)}x looks sane`);

  const ageDays = pool.createdAt ? (now - Date.parse(pool.createdAt)) / 86_400_000 : null;
  if (ageDays == null || !Number.isFinite(ageDays)) add(10, "pool age unknown");
  else if (ageDays < 7) add(20, `pool is only ${Math.max(0, ageDays).toFixed(1)} days old`);
  else if (ageDays < 30) add(10, `pool is ${ageDays.toFixed(0)} days old`);
  else reasons.push(`+0 pool age ${ageDays.toFixed(0)} days`);

  const chg = Math.abs(pool.priceChange24hPct ?? 0);
  if (chg > 50) add(20, `24h move ${chg.toFixed(0)}%`);
  else if (chg > 20) add(12, `24h move ${chg.toFixed(0)}%`);
  else if (chg > 10) add(6, `24h move ${chg.toFixed(1)}%`);
  else reasons.push(`+0 24h move ${chg.toFixed(1)}%`);

  if (pool.traders24h == null) add(8, "unique traders unknown");
  else if (pool.traders24h < 50) add(15, `only ${pool.traders24h} unique traders in 24h`);
  else if (pool.traders24h < 500) add(7, `${pool.traders24h} unique traders in 24h`);
  else reasons.push(`+0 ${pool.traders24h.toLocaleString()} unique traders in 24h`);

  risk = Math.min(100, risk);
  return { ...pool, volReserveRatio: volReserve, ageDays, flags, excluded, riskScore: risk, riskReasons: reasons };
}

// ---- Fee vs impermanent loss maths ---------------------------------------

export function feeEstimate({ volume24hUsd, feeTierPct, reserveUsd, depositUsd }) {
  // Share of pool fees if you add `depositUsd` on top of current reserve.
  // Deliberately conservative: no extra concentrated-liquidity boost is
  // claimed, because active in-range liquidity is not in the public API.
  const share = depositUsd / (reserveUsd + depositUsd);
  const poolFeesPerDay = volume24hUsd * (feeTierPct / 100);
  const feesPerDay = poolFeesPerDay * share;
  return {
    share,
    poolFeesPerDay,
    feesPerDay,
    feeAprPct: depositUsd > 0 ? (feesPerDay * 365 / depositUsd) * 100 : 0,
  };
}

export function impermanentLossFullRange(priceRatio) {
  // Classic constant-product IL vs holding, priceRatio = P1 / P0.
  if (!(priceRatio > 0)) return null;
  return (2 * Math.sqrt(priceRatio)) / (1 + priceRatio) - 1;
}

// Concentrated position (Uniswap-v3-style maths, same shape as Raydium CLMM /
// Orca Whirlpools / Meteora DLMM bins approximated as a continuous range).
// Prices are quote-per-base; deposit is valued in quote terms at entry.
export function concentratedPosition({ depositUsd, entryPrice, rangePct }) {
  const pa = entryPrice * (1 - rangePct / 100);
  const pb = entryPrice * (1 + rangePct / 100);
  const sqrtP = Math.sqrt(entryPrice), sqrtPa = Math.sqrt(pa), sqrtPb = Math.sqrt(pb);
  const liquidity = depositUsd / (2 * sqrtP - entryPrice / sqrtPb - sqrtPa);
  const baseAmount = liquidity * (1 / sqrtP - 1 / sqrtPb);
  const quoteAmount = liquidity * (sqrtP - sqrtPa);
  return { pa, pb, liquidity, baseAmount, quoteAmount };
}

export function positionValueAt({ depositUsd, entryPrice, exitPrice, rangePct }) {
  if (rangePct == null) {
    // Full range: value scales with sqrt of price ratio (50/50 entry).
    const ratio = exitPrice / entryPrice;
    return {
      lpValue: depositUsd * Math.sqrt(ratio),
      hodlValue: depositUsd * (0.5 * ratio + 0.5),
    };
  }
  const { pa, pb, liquidity, baseAmount, quoteAmount } =
    concentratedPosition({ depositUsd, entryPrice, rangePct });
  let lpValue;
  if (exitPrice <= pa) lpValue = exitPrice * liquidity * (1 / Math.sqrt(pa) - 1 / Math.sqrt(pb));
  else if (exitPrice >= pb) lpValue = liquidity * (Math.sqrt(pb) - Math.sqrt(pa));
  else lpValue = liquidity * (2 * Math.sqrt(exitPrice) - exitPrice / Math.sqrt(pb) - Math.sqrt(pa));
  return { lpValue, hodlValue: exitPrice * baseAmount + quoteAmount, pa, pb };
}

export function scenario({ depositUsd, entryPrice, priceMovePct, rangePct, feesPerDay, days, inRangeFraction }) {
  const exitPrice = entryPrice * (1 + priceMovePct / 100);
  const { lpValue, hodlValue } = positionValueAt({ depositUsd, entryPrice, exitPrice, rangePct });
  const fees = feesPerDay * days * inRangeFraction;
  const ilUsd = lpValue - hodlValue;
  return {
    priceMovePct, exitPrice, lpValue, hodlValue, ilUsd,
    ilPct: hodlValue > 0 ? (ilUsd / hodlValue) * 100 : 0,
    fees, netVsHodl: ilUsd + fees, netVsDeposit: lpValue + fees - depositUsd,
    inRange: rangePct == null || Math.abs(priceMovePct) <= rangePct,
  };
}

// Short historical backtest from OHLCV candles [ts, o, h, l, c, volumeUsd].
// Approximation, stated in the UI: reserve and fee tier held at today's
// values, fees accrue only on candles closing inside the range, entry at the
// first candle's close with the range centred there.
export function backtest({ candles, depositUsd, rangePct, feeTierPct, reserveUsd }) {
  const rows = (candles || []).filter((c) => Array.isArray(c) && c[4] > 0)
    .slice().sort((a, b) => a[0] - b[0]);
  if (rows.length < 2) return null;
  const entryPrice = rows[0][4];
  const share = depositUsd / (reserveUsd + depositUsd);
  let fees = 0, inRangeCandles = 0;
  for (const [, , , , close, volume] of rows.slice(1)) {
    const inRange = rangePct == null || Math.abs(close / entryPrice - 1) * 100 <= rangePct;
    if (inRange) { inRangeCandles += 1; fees += (volume || 0) * (feeTierPct / 100) * share; }
  }
  const exitPrice = rows[rows.length - 1][4];
  const { lpValue, hodlValue } = positionValueAt({ depositUsd, entryPrice, exitPrice, rangePct });
  return {
    candles: rows.length, entryPrice, exitPrice,
    priceMovePct: (exitPrice / entryPrice - 1) * 100,
    inRangeFraction: inRangeCandles / (rows.length - 1),
    fees, lpValue, hodlValue, ilUsd: lpValue - hodlValue,
    netVsHodl: lpValue - hodlValue + fees,
    startTs: rows[0][0], endTs: rows[rows.length - 1][0],
  };
}
