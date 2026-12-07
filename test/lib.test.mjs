import test from "node:test";
import assert from "node:assert/strict";
import {
  parseFeeTierPct, canonicalMints, assessPool, feeEstimate,
  impermanentLossFullRange, positionValueAt, scenario, backtest,
} from "../lib.mjs";

const pool = (over = {}) => ({
  address: "A".repeat(40), name: "SOL / USDC", dexId: "orca", family: "Orca",
  baseSymbol: "SOL", quoteSymbol: "USDC", baseMint: "So111", quoteMint: "EPjFW",
  priceUsd: 60, reserveUsd: 5_000_000, volume24hUsd: 10_000_000,
  priceChange24hPct: 3, fdvUsd: 8e8, createdAt: "2025-01-01T00:00:00Z",
  traders24h: 5000, ...over,
});

test("fee tier parsed from pool name only when plausible", () => {
  assert.equal(parseFeeTierPct("SOL / USDT 0.01%"), 0.01);
  assert.equal(parseFeeTierPct("SOL / USDC"), null);
  assert.equal(parseFeeTierPct("X / Y 99%"), null);
});

test("spoof mint and look-alike symbol are excluded", () => {
  const good = pool();
  const spoof = pool({ baseMint: "FakeMint", reserveUsd: 50_000 });
  const canonical = canonicalMints([good, spoof]);
  assert.equal(canonical.SOL, "So111");
  assert.equal(assessPool(spoof, canonical).excluded, true);
  assert.equal(assessPool(pool({ quoteSymbol: "USDC".replace("S", "Ѕ") }), canonical).excluded, true);
  assert.equal(assessPool(good, canonical).excluded, false);
  // Regression from live data: a spoof claiming $1.64B reserve on tiny
  // volume must not become the canonical mint.
  const whaleSpoof = pool({ baseMint: "WhaleFake", reserveUsd: 1_640_000_000, volume24hUsd: 188_000, family: "Raydium", dexId: "raydium-clmm" });
  const canon2 = canonicalMints([good, pool({ family: "Meteora", dexId: "meteora" }), whaleSpoof]);
  assert.equal(canon2.SOL, "So111");
  assert.equal(assessPool(whaleSpoof, canon2).excluded, true);
});

test("dust reserve excluded; risk reasons explain the score", () => {
  const dust = assessPool(pool({ reserveUsd: 500 }), {});
  assert.equal(dust.excluded, true);
  const a = assessPool(pool(), {});
  assert.ok(a.riskScore >= 0 && a.riskScore <= 100);
  assert.ok(a.riskReasons.length >= 4);
});

test("fee estimate share maths", () => {
  const f = feeEstimate({ volume24hUsd: 1_000_000, feeTierPct: 0.25, reserveUsd: 9_000, depositUsd: 1_000 });
  assert.equal(f.share, 0.1);
  assert.equal(f.feesPerDay, 250);
});

test("full-range IL known values", () => {
  assert.ok(Math.abs(impermanentLossFullRange(1)) < 1e-12);
  assert.ok(Math.abs(impermanentLossFullRange(4) - -0.2) < 1e-12); // 2*2/5-1
  assert.ok(Math.abs(impermanentLossFullRange(0.25) - -0.2) < 1e-12);
});

test("concentrated position: entry value, boundaries, IL worse than full range", () => {
  const atEntry = positionValueAt({ depositUsd: 1000, entryPrice: 60, exitPrice: 60, rangePct: 20 });
  assert.ok(Math.abs(atEntry.lpValue - 1000) < 1e-6);
  assert.ok(Math.abs(atEntry.hodlValue - 1000) < 1e-6);
  const up = positionValueAt({ depositUsd: 1000, entryPrice: 60, exitPrice: 120, rangePct: 20 });
  const full = positionValueAt({ depositUsd: 1000, entryPrice: 60, exitPrice: 120, rangePct: null });
  assert.ok(up.lpValue < full.lpValue, "out-of-range concentrated LP caps upside");
  assert.ok(up.hodlValue > up.lpValue);
  const down = positionValueAt({ depositUsd: 1000, entryPrice: 60, exitPrice: 6, rangePct: 20 });
  assert.ok(down.lpValue >= 0 && down.lpValue < 200);
});

test("scenario net = fees + IL", () => {
  const s = scenario({ depositUsd: 1000, entryPrice: 60, priceMovePct: 0, rangePct: 20, feesPerDay: 2, days: 30, inRangeFraction: 0.5 });
  assert.equal(s.fees, 30);
  assert.ok(Math.abs(s.ilUsd) < 1e-6);
  assert.ok(Math.abs(s.netVsHodl - 30) < 1e-6);
});

test("backtest accrues fees only in range", () => {
  const candles = [[0, 60, 60, 60, 60, 0], [1, 60, 60, 60, 61, 1_000_000], [2, 61, 61, 61, 90, 1_000_000]];
  const bt = backtest({ candles, depositUsd: 1000, rangePct: 20, feeTierPct: 0.25, reserveUsd: 9_000 });
  assert.equal(bt.inRangeFraction, 0.5);
  assert.equal(bt.fees, 250); // only first candle in range
  assert.ok(bt.ilUsd < 0);
});

import { matchesQuery } from "../lib.mjs";
test("exact pair matching rejects fuzzy search neighbours", () => {
  assert.equal(matchesQuery({ baseSymbol: "Bonk", quoteSymbol: "SOL" }, "BONK SOL"), true);
  assert.equal(matchesQuery({ baseSymbol: "PONKE", quoteSymbol: "SOL" }, "BONK SOL"), false);
  assert.equal(matchesQuery({ baseSymbol: "USDC", quoteSymbol: "SOL" }, "SOL/USDC"), true);
});
