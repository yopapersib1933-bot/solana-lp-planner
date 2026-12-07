// Solana LP Position Planner — zero-dependency Node server.
// CoinGecko is the core data source. The API key (if any) is read server-side
// only, from COINGECKO_API_KEY or COINGECKO_API_KEY_FILE, and is never sent
// to the browser. Without a key it falls back to the public GeckoTerminal
// API (CoinGecko's onchain product), so the README flow works for anyone.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { DEX_FAMILIES, normalizePool, canonicalMints, assessPool, matchesQuery } from "./lib.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT || 4173);

async function loadKey() {
  if (process.env.COINGECKO_API_KEY) return process.env.COINGECKO_API_KEY.trim();
  if (process.env.COINGECKO_API_KEY_FILE) {
    try { return (await readFile(process.env.COINGECKO_API_KEY_FILE, "utf8")).trim(); }
    catch { return null; }
  }
  return null;
}
const API_KEY = await loadKey();
const PLAN = (process.env.COINGECKO_PLAN || "pro").toLowerCase(); // pro | demo
const BASE = API_KEY
  ? (PLAN === "demo" ? "https://api.coingecko.com/api/v3/onchain" : "https://pro-api.coingecko.com/api/v3/onchain")
  : "https://api.geckoterminal.com/api/v2";
const SOURCE_LABEL = API_KEY
  ? `CoinGecko API (${PLAN === "demo" ? "Demo" : "Pro/Analyst"} plan, key server-side)`
  : "GeckoTerminal public API by CoinGecko (no key configured)";

const cache = new Map();
async function cg(path, ttlMs = 60_000) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const headers = { accept: "application/json" };
  if (API_KEY) headers[PLAN === "demo" ? "x-cg-demo-api-key" : "x-cg-pro-api-key"] = API_KEY;
  const res = await fetch(BASE + path, { headers, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`CoinGecko ${res.status} for ${path.split("?")[0]}`);
  const data = await res.json();
  cache.set(path, { at: Date.now(), data });
  return data;
}

// Verify our DEX ids against the live Solana DEX list (cached 1h).
async function verifiedDexes() {
  try {
    const d = await cg("/networks/solana/dexes?page=1", 3_600_000);
    const live = new Map((d.data || []).map((x) => [x.id, x.attributes?.name]));
    return Object.keys(DEX_FAMILIES).map((id) => ({ id, name: live.get(id) || null, verified: live.has(id) }));
  } catch {
    return Object.keys(DEX_FAMILIES).map((id) => ({ id, name: null, verified: false }));
  }
}

async function compare(query) {
  const q = encodeURIComponent(query);
  const [search, dexes] = await Promise.all([
    cg(`/search/pools?query=${q}&network=solana&include=base_token,quote_token,dex&page=1`),
    verifiedDexes(),
  ]);
  const included = Object.fromEntries((search.included || []).map((i) => [i.id, i]));
  const pools = (search.data || []).map((r) => normalizePool(r, included));
  const familyPools = pools.filter((p) => p.family);
  const exact = familyPools.filter((p) => matchesQuery(p, query));
  const candidates = exact.length ? exact : familyPools;
  const matchMode = exact.length ? "exact-pair" : "fuzzy-fallback";
  const canonical = canonicalMints(candidates);
  const assessed = candidates.map((p) => assessPool(p, canonical));
  const recommended = assessed.filter((p) => !p.excluded)
    .sort((a, b) => a.riskScore - b.riskScore || (b.reserveUsd || 0) - (a.reserveUsd || 0));
  const filtered = assessed.filter((p) => p.excluded);
  // Head-to-head = deepest qualifying pool per family (the venue's main
  // pool for this pair). Risk is shown on the card, not used to quietly
  // substitute a sleepy side pool with prettier numbers.
  const bestByFamily = {};
  for (const p of recommended) {
    if (!bestByFamily[p.family] || (p.reserveUsd || 0) > (bestByFamily[p.family].reserveUsd || 0)) {
      bestByFamily[p.family] = p;
    }
  }
  return {
    query, matchMode, source: SOURCE_LABEL, fetchedAt: new Date().toISOString(),
    verifiedDexes: dexes, canonicalMints: canonical,
    bestByFamily, recommended, filtered,
    otherDexCount: pools.length - familyPools.length,
  };
}

const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };
function sendJson(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (url.pathname === "/api/health") {
      return sendJson(res, 200, { ok: true, source: SOURCE_LABEL, keyConfigured: Boolean(API_KEY) });
    }
    if (url.pathname === "/api/compare") {
      const query = (url.searchParams.get("q") || "SOL USDC").slice(0, 60);
      return sendJson(res, 200, await compare(query));
    }
    if (url.pathname === "/api/ohlcv") {
      const pool = url.searchParams.get("pool") || "";
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool)) return sendJson(res, 400, { error: "invalid pool address" });
      const data = await cg(`/networks/solana/pools/${pool}/ohlcv/hour?aggregate=4&limit=42&currency=usd&token=base`, 300_000);
      return sendJson(res, 200, { pool, candles: data?.data?.attributes?.ohlcv_list || [], source: SOURCE_LABEL });
    }
    // Static: public/ plus lib.mjs shared with the browser.
    const rel = url.pathname === "/" ? "public/index.html"
      : url.pathname === "/lib.mjs" ? "lib.mjs"
      : "public" + normalize(url.pathname);
    if (rel.includes("..")) { res.writeHead(403); return res.end("forbidden"); }
    const body = await readFile(join(ROOT, rel));
    res.writeHead(200, { "content-type": MIME[extname(rel)] || "application/octet-stream" });
    return res.end(body);
  } catch (err) {
    if (url.pathname.startsWith("/api/")) return sendJson(res, 502, { error: String(err.message || err) });
    res.writeHead(404); return res.end("not found");
  }
});

server.listen(PORT, () => console.log(`Solana LP Planner on http://localhost:${PORT} — ${SOURCE_LABEL}`));
