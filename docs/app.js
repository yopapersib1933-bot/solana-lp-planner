import { feeEstimate, scenario, backtest, DEFAULT_FEE_TIER_PCT, DEX_FAMILIES, normalizePool, canonicalMints, assessPool, matchesQuery } from "./lib.mjs";

const $ = (id) => document.getElementById(id);
const fmt$ = (v) => v == null || !Number.isFinite(v) ? "—"
  : (v < 0 ? "-$" : "$") + Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: Math.abs(v) < 10 ? 2 : 0 });
const fmtPct = (v, d = 1) => v == null || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));


// Static-hosting fallback (e.g. GitHub Pages): no server, no API key.
// Calls the public GeckoTerminal API by CoinGecko directly from the browser
// (CORS-enabled) and runs the same lib.mjs filtering/ranking as server.mjs.
const GT = "https://api.geckoterminal.com/api/v2";
async function gtJson(path) {
  const r = await fetch(GT + path, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`GeckoTerminal ${r.status}`);
  return r.json();
}
async function compareDirect(query) {
  const q = encodeURIComponent(query);
  const [search, dexData] = await Promise.all([
    gtJson(`/search/pools?query=${q}&network=solana&include=base_token,quote_token,dex&page=1`),
    gtJson(`/networks/solana/dexes?page=1`).catch(() => null),
  ]);
  const live = new Map((dexData?.data || []).map((x) => [x.id, x.attributes?.name]));
  const verifiedDexes = Object.keys(DEX_FAMILIES).map((id) => ({ id, name: live.get(id) || null, verified: live.has(id) }));
  const included = Object.fromEntries((search.included || []).map((i) => [i.id, i]));
  const pools = (search.data || []).map((r) => normalizePool(r, included));
  const familyPools = pools.filter((p) => p.family);
  const exact = familyPools.filter((p) => matchesQuery(p, query));
  const candidates = exact.length ? exact : familyPools;
  const canonical = canonicalMints(candidates);
  const assessed = candidates.map((p) => assessPool(p, canonical));
  const recommended = assessed.filter((p) => !p.excluded)
    .sort((a, b) => a.riskScore - b.riskScore || (b.reserveUsd || 0) - (a.reserveUsd || 0));
  const filtered = assessed.filter((p) => p.excluded);
  const bestByFamily = {};
  for (const p of recommended) {
    if (!bestByFamily[p.family] || (p.reserveUsd || 0) > (bestByFamily[p.family].reserveUsd || 0)) bestByFamily[p.family] = p;
  }
  return { query, matchMode: exact.length ? "exact-pair" : "fuzzy-fallback",
    source: "GeckoTerminal public API by CoinGecko (static live demo, no key)",
    fetchedAt: new Date().toISOString(), verifiedDexes, canonicalMints: canonical,
    bestByFamily, recommended, filtered, otherDexCount: pools.length - familyPools.length };
}
async function fetchCompare(query) {
  try {
    const r = await fetch(`api/compare?q=${encodeURIComponent(query)}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    return j;
  } catch { return compareDirect(query); }
}
async function fetchOhlcv(pool) {
  try {
    const r = await fetch(`api/ohlcv?pool=${encodeURIComponent(pool)}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    return j;
  } catch {
    const d = await gtJson(`/networks/solana/pools/${pool}/ohlcv/hour?aggregate=4&limit=42&currency=usd&token=base`);
    return { pool, candles: d?.data?.attributes?.ohlcv_list || [] };
  }
}

let data = null;
let selectedAddress = null;

const PRESETS = ["SOL USDC", "SOL USDT", "WBTC SOL", "JITOSOL SOL", "BONK SOL", "WIF SOL"];
$("presets").innerHTML = PRESETS.map((p) => `<button data-q="${p}">${p.replace(" ", "/")}</button>`).join("");
$("presets").addEventListener("click", (e) => {
  const q = e.target.dataset?.q; if (!q) return;
  $("q").value = q; load();
});

function inputs() {
  return {
    deposit: Math.max(10, Number($("deposit").value) || 1000),
    days: Math.min(365, Math.max(1, Number($("days").value) || 30)),
    rangePct: $("fullRange").checked ? null : Math.min(95, Math.max(1, Number($("range").value) || 20)),
    feeTierOverride: $("feeTier").value === "" ? null : Number($("feeTier").value),
    inRangeFraction: Math.min(100, Math.max(0, Number($("inRange").value) || 0)) / 100,
  };
}
function feeTierFor(pool, inp) {
  if (inp.feeTierOverride != null) return { pct: inp.feeTierOverride, source: "your override" };
  if (pool.feeTierPctFromName != null) return { pct: pool.feeTierPctFromName, source: "from pool name" };
  const pct = DEFAULT_FEE_TIER_PCT[pool.dexId] ?? 0.25;
  return { pct, source: `starting assumption for ${pool.dexLabel} — API does not publish tier, verify on venue` };
}
function enrich(pool, inp) {
  const tier = feeTierFor(pool, inp);
  const fee = feeEstimate({ volume24hUsd: pool.volume24hUsd, feeTierPct: tier.pct, reserveUsd: pool.reserveUsd, depositUsd: inp.deposit });
  const flat = scenario({ depositUsd: inp.deposit, entryPrice: pool.priceUsd, priceMovePct: 0, rangePct: inp.rangePct, feesPerDay: fee.feesPerDay, days: inp.days, inRangeFraction: inp.inRangeFraction });
  const up = scenario({ depositUsd: inp.deposit, entryPrice: pool.priceUsd, priceMovePct: inp.rangePct ?? 50, rangePct: inp.rangePct, feesPerDay: fee.feesPerDay, days: inp.days, inRangeFraction: inp.inRangeFraction });
  return { pool, tier, fee, flat, up };
}

function render() {
  if (!data) return;
  const inp = inputs();
  $("assumptions").textContent =
    `Assumptions on the table: $${inp.deposit.toLocaleString()} for ${inp.days} days, ${inp.rangePct == null ? "full range" : `±${inp.rangePct}% range`}, in range ${(inp.inRangeFraction * 100).toFixed(0)}% of the time, fees at today's 24h volume. Fee tier per pool is labelled on each card. Nothing here is a promised APR.`;

  const best = ["Raydium", "Orca", "Meteora"].map((f) => data.bestByFamily[f]).filter(Boolean).map((p) => enrich(p, inp));
  if (!best.some((b) => b.pool.address === selectedAddress)) selectedAddress = best[0]?.pool.address || null;

  // Verdict: highest fees among pools whose risk is not in the top band,
  // with the trade-off stated instead of a naked APR ranking.
  const sane = best.filter((b) => b.pool.riskScore <= 45);
  const winner = (sane.length ? sane : best).slice().sort((a, b) => b.fee.feesPerDay - a.fee.feesPerDay)[0];
  if (winner) {
    const others = best.filter((b) => b !== winner)
      .map((b) => `${b.pool.family} ${fmt$(b.fee.feesPerDay)}/day at risk ${b.pool.riskScore}`).join(", ");
    $("verdict").hidden = false;
    $("verdict").innerHTML = `<h2>Verdict for ${esc(data.query)}</h2>
      <p><strong>${esc(winner.pool.dexLabel)} — ${esc(winner.pool.name)}</strong> earns the most fees among the lower-risk venues:
      ${fmt$(winner.fee.feesPerDay)}/day on ${fmt$(inp.deposit)} (${winner.fee.feeAprPct.toFixed(1)}% fee APR at today's volume),
      risk score ${winner.pool.riskScore}/100. Compare: ${esc(others || "no other venue has a qualifying pool")}.
      ${data.filtered.length} pool(s) were filtered out as spoof/dust/broken before this ranking.</p>`;
  } else $("verdict").hidden = true;

  $("cards").innerHTML = best.length ? best.map(({ pool, tier, fee, flat, up }) => `
    <button class="pool ${pool.address === selectedAddress ? "selected" : ""}" data-addr="${esc(pool.address)}">
      <h3>${esc(pool.family)}</h3><div class="dex">${esc(pool.dexLabel)} · ${esc(pool.name)}</div>
      <div class="kv">
        <span>Reserve</span><b>${fmt$(pool.reserveUsd)}</b>
        <span>24h volume</span><b>${fmt$(pool.volume24hUsd)} (${pool.volReserveRatio?.toFixed(2)}x reserve)</b>
        <span>Price / 24h</span><b>${fmt$(pool.priceUsd)} · ${fmtPct(pool.priceChange24hPct)}</b>
        <span>Fee tier</span><b>${tier.pct}% <span class="hint">(${esc(tier.source)})</span></b>
        <span>Your fees/day</span><b class="pos">${fmt$(fee.feesPerDay)}</b>
        <span>Fee APR (today's vol)</span><b>${fee.feeAprPct.toFixed(1)}%</b>
        <span>Net vs hold, flat ${inp.days}d</span><b class="${flat.netVsHodl >= 0 ? "pos" : "neg"}">${fmt$(flat.netVsHodl)}</b>
        <span>Net vs hold, +${inp.rangePct ?? 50}% move</span><b class="${up.netVsHodl >= 0 ? "pos" : "neg"}">${fmt$(up.netVsHodl)} (IL ${fmt$(up.ilUsd)})</b>
      </div>
      <div class="hint">Risk ${pool.riskScore}/100 — lower is safer</div>
      <div class="risk"><i style="width:${pool.riskScore}%"></i></div>
      <ul class="reasons">${pool.riskReasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      ${pool.flags.length ? `<ul class="flags">${pool.flags.map((f) => `<li>⚠ ${esc(f)}</li>`).join("")}</ul>` : ""}
      <p class="addr">${esc(pool.address)}</p>
    </button>`).join("")
    : `<p class="hint">No qualifying Raydium/Orca/Meteora pool for this search. Try another pair — filtered pools are listed below with reasons.</p>`;

  $("cards").querySelectorAll(".pool").forEach((el) =>
    el.addEventListener("click", () => { selectedAddress = el.dataset.addr; render(); }));

  const sel = best.find((b) => b.pool.address === selectedAddress) || best[0];
  if (sel) { drawChart(sel, inp); renderScenarios(sel, inp); }

  const row = (p) => {
    const e = enrich(p, inp);
    return `<tr><td>${esc(p.dexLabel)} · ${esc(p.name)}</td><td>${fmt$(p.reserveUsd)}</td><td>${fmt$(p.volume24hUsd)}</td>
      <td>${p.volReserveRatio?.toFixed(2) ?? "—"}x</td><td>${fmtPct(p.priceChange24hPct)}</td>
      <td>${e.fee.feeAprPct.toFixed(1)}%</td><td>${p.riskScore}</td>
      <td>${p.flags.map(esc).join("; ") || "—"}</td></tr>`;
  };
  const head = `<table><thead><tr><th>Pool</th><th>Reserve</th><th>Vol 24h</th><th>Vol/Res</th><th>24h</th><th>Fee APR*</th><th>Risk</th><th>Flags</th></tr></thead><tbody>`;
  $("allPools").innerHTML = data.recommended.length ? head + data.recommended.map(row).join("") + "</tbody></table><p class='hint'>*At today's volume and the labelled fee-tier assumption.</p>" : "<p class='hint'>None.</p>";
  $("filtered").innerHTML = data.filtered.length
    ? `<table><thead><tr><th>Pool</th><th>Reserve</th><th>Vol 24h</th><th>Why filtered</th></tr></thead><tbody>${
        data.filtered.map((p) => `<tr><td>${esc(p.dexLabel)} · ${esc(p.name)}</td><td>${fmt$(p.reserveUsd)}</td><td>${fmt$(p.volume24hUsd)}</td><td style="white-space:normal;text-align:left">${p.flags.map(esc).join("; ")}</td></tr>`).join("")}</tbody></table>`
    : "<p class='hint'>Nothing filtered for this search.</p>";
}

function renderScenarios(sel, inp) {
  const moves = [-75, -50, -30, -20, -10, 0, 10, 20, 30, 50, 100, 200];
  const rows = moves.map((m) => scenario({ depositUsd: inp.deposit, entryPrice: sel.pool.priceUsd, priceMovePct: m, rangePct: inp.rangePct, feesPerDay: sel.fee.feesPerDay, days: inp.days, inRangeFraction: inp.inRangeFraction }));
  $("scenarioTable").innerHTML = `<table><thead><tr><th>Price move</th><th>LP value</th><th>Holding</th><th>IL</th><th>Fees ${inp.days}d</th><th>Net vs hold</th><th>In range at end</th></tr></thead><tbody>${
    rows.map((r) => `<tr><td>${fmtPct(r.priceMovePct, 0)}</td><td>${fmt$(r.lpValue)}</td><td>${fmt$(r.hodlValue)}</td>
      <td class="neg">${fmt$(r.ilUsd)} (${r.ilPct.toFixed(1)}%)</td><td class="pos">${fmt$(r.fees)}</td>
      <td class="${r.netVsHodl >= 0 ? "pos" : "neg"}"><b>${fmt$(r.netVsHodl)}</b></td><td>${r.inRange ? "yes" : "no"}</td></tr>`).join("")}</tbody></table>`;
}

function drawChart(sel, inp) {
  const c = $("chart"), ctx = c.getContext("2d");
  const W = c.width, H = c.height, pad = 46;
  ctx.clearRect(0, 0, W, H);
  const moves = []; for (let m = -80; m <= 200; m += 4) moves.push(m);
  const pts = moves.map((m) => scenario({ depositUsd: inp.deposit, entryPrice: sel.pool.priceUsd, priceMovePct: m, rangePct: inp.rangePct, feesPerDay: sel.fee.feesPerDay, days: inp.days, inRangeFraction: inp.inRangeFraction }));
  const maxY = Math.max(...pts.map((p) => Math.abs(p.netVsHodl)), 1) * 1.15;
  const x = (m) => pad + ((m + 80) / 280) * (W - pad * 2);
  const y = (v) => H / 2 - (v / maxY) * (H / 2 - pad);
  ctx.strokeStyle = "#24314d"; ctx.fillStyle = "#93a4c4"; ctx.font = "12px system-ui";
  ctx.beginPath(); ctx.moveTo(pad, y(0)); ctx.lineTo(W - pad, y(0)); ctx.stroke();
  for (const m of [-80, -40, 0, 40, 80, 120, 200]) ctx.fillText(`${m}%`, x(m) - 12, H - 14);
  ctx.fillText(`net vs hold (${sel.pool.dexLabel})`, pad, 20);
  ctx.fillText(fmt$(maxY), 4, y(maxY) + 4); ctx.fillText(fmt$(-maxY), 4, y(-maxY) + 4);
  if (inp.rangePct != null) {
    ctx.fillStyle = "rgba(61,220,151,.08)";
    ctx.fillRect(x(-inp.rangePct), pad, x(inp.rangePct) - x(-inp.rangePct), H - pad * 2);
    ctx.fillStyle = "#93a4c4"; ctx.fillText("range", x(0) - 14, pad + 14);
  }
  ctx.strokeStyle = "#3ddc97"; ctx.lineWidth = 2.5; ctx.beginPath();
  pts.forEach((p, i) => i ? ctx.lineTo(x(p.priceMovePct), y(p.netVsHodl)) : ctx.moveTo(x(p.priceMovePct), y(p.netVsHodl)));
  ctx.stroke(); ctx.lineWidth = 1;
}

$("backtestBtn").addEventListener("click", async () => {
  if (!selectedAddress || !data) return;
  const inp = inputs();
  const pool = data.recommended.find((p) => p.address === selectedAddress);
  $("backtestOut").innerHTML = "<p class='hint'>Fetching OHLCV…</p>";
  try {
    const j = await fetchOhlcv(selectedAddress);
    const tier = feeTierFor(pool, inp);
    const bt = backtest({ candles: j.candles, depositUsd: inp.deposit, rangePct: inp.rangePct, feeTierPct: tier.pct, reserveUsd: pool.reserveUsd });
    if (!bt) throw new Error("not enough OHLCV candles for this pool");
    $("backtestOut").innerHTML = `<div class="kv" style="max-width:560px">
      <span>Window</span><b>${new Date(bt.startTs * 1000).toISOString().slice(0, 16)} → ${new Date(bt.endTs * 1000).toISOString().slice(0, 16)} UTC (${bt.candles} × 4h candles)</b>
      <span>Price move</span><b>${fmtPct(bt.priceMovePct)}</b>
      <span>Time in range</span><b>${(bt.inRangeFraction * 100).toFixed(0)}%</b>
      <span>Fees earned (est.)</span><b class="pos">${fmt$(bt.fees)}</b>
      <span>Impermanent loss</span><b class="neg">${fmt$(bt.ilUsd)}</b>
      <span>Net vs holding</span><b class="${bt.netVsHodl >= 0 ? "pos" : "neg"}">${fmt$(bt.netVsHodl)}</b></div>
      <p class="hint">Past volume is not future volume. Reserve held at today's ${fmt$(pool.reserveUsd)}; fee tier ${tier.pct}% (${esc(tier.source)}).</p>`;
  } catch (e) { $("backtestOut").innerHTML = `<p class="neg">Backtest failed: ${esc(e.message)}</p>`; }
});

async function load() {
  $("status").textContent = "Fetching live pools from CoinGecko…";
  try {
    const j = await fetchCompare($("q").value.trim() || "SOL USDC");
    data = j; selectedAddress = null;
    const verified = j.verifiedDexes.filter((d) => d.verified).map((d) => d.id).join(", ");
    $("source").textContent = `${j.source} · fetched ${new Date(j.fetchedAt).toLocaleTimeString()} · DEX ids verified live: ${verified || "check failed"}`;
    $("attribution").textContent = j.source;
    $("status").textContent = j.recommended.length ? "" : "No qualifying pool found — see filtered list for why.";
    render();
  } catch (e) {
    $("status").textContent = `Could not load live data: ${e.message}. Check your connection and retry.`;
  }
}
$("go").addEventListener("click", load);
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter") load(); });
for (const id of ["deposit", "days", "range", "fullRange", "feeTier", "inRange"])
  $(id).addEventListener("input", render);
load();
