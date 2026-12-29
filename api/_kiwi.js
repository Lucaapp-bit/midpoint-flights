// Kiwi.com flight search through its public MCP server (no key): adds low-cost
// carriers (Ryanair, Wizz Air, Pegasus, easyJet...). Never throws; disable with KIWI_MCP=0.

const URL_MCP = "https://mcp.kiwi.com";
const TIMEOUT_MS = 25000;

const enabled = () => process.env.KIWI_MCP !== "0";


// Kiwi's public endpoint throttles bursts ("Something went wrong"): few calls at a time.
const MAX_PARALLEL = 3;
let running = 0;
const waiting = [];
const QUEUE_MAX_MS = 8000;   // a call that cannot start within this time gives up instead of eating its own deadline
const CALL_MS = 12000;       // time budget of a call, counted from when it actually starts
const slot = () => new Promise((go, no) => {
  if (running < MAX_PARALLEL) { running++; go(); return; }
  const entry = () => { clearTimeout(t); go(); };
  const t = setTimeout(() => { const i = waiting.indexOf(entry); if (i >= 0) waiting.splice(i, 1); no(new Error("queue")); }, QUEUE_MAX_MS);
  waiting.push(entry);
});
const release = () => { const n = waiting.shift(); if (n) n(); else running--; };

let session = null; // { p: Promise<string>, at }
let rid = 1;

async function rpc(body, sid, ms) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (sid) headers["mcp-session-id"] = sid;
  const r = await fetch(URL_MCP, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`Kiwi ${r.status}`);
  const text = await r.text();
  let msg = null;
  if (text.trim().startsWith("{")) msg = JSON.parse(text);
  else for (const line of text.split("\n")) if (line.startsWith("data:")) { try { const j = JSON.parse(line.slice(5)); if (j.id === body.id) msg = j; } catch {} }
  return { msg, sid: r.headers.get("mcp-session-id") || sid };
}

function getSession(ms) {
  if (session && Date.now() - session.at < 4 * 60000) return session.p;
  const p = (async () => {
    const init = await rpc({ jsonrpc: "2.0", id: rid++, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "midpoint-flights", version: "1" } } }, null, ms);
    const id = init.sid || "";
    try { await rpc({ jsonrpc: "2.0", method: "notifications/initialized" }, id, ms); } catch {}
    return id;
  })();
  session = { p, at: Date.now() };
  p.catch(() => { if (session && session.p === p) session = null; });
  return p;
}

// Same search asked again within a few minutes (quick pass, then full pass; shared links): answered from memory.
const CACHE_MS = 5 * 60000;
const cache = new Map();   // key -> { at, p }
async function search(args, deadline) {
  const key = JSON.stringify(args), hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.p;
  const p = (async () => {
    await slot();
    try { return await searchRetry(args, Math.min(deadline, Date.now() + CALL_MS)); } finally { release(); }
  })();
  cache.set(key, { at: Date.now(), p });
  p.catch(() => { const c = cache.get(key); if (c && c.p === p) cache.delete(key); });   // never cache failures
  if (cache.size > 400) for (const k of cache.keys()) { cache.delete(k); if (cache.size <= 300) break; }
  return p;
}

async function searchRetry(args, deadline) {
  const call = async () => {
    const ms = Math.min(TIMEOUT_MS, deadline - Date.now());
    if (ms <= 500) throw new Error("deadline");
    const sid = await getSession(ms);
    const { msg } = await rpc({ jsonrpc: "2.0", id: rid++, method: "tools/call", params: { name: "search-flight", arguments: args } }, sid, ms);
    const t = msg && msg.result && msg.result.content && msg.result.content.find((c) => c.type === "text");
    if (!t) throw new Error("Kiwi: empty");
    const j = JSON.parse(t.text);
    if (j.error) throw new Error("Kiwi: " + j.error);   // transient on their side: retried below
    return j;
  };
  let err;
  for (let i = 0; i < 3; i++) {
    try { return await call(); } catch (e) {
      err = e;
      if (e.message === "deadline") break;
      session = null;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw err;
}

const dmy = (iso) => iso.split("-").reverse().join("/");

function toLeg(it, returnDate) {
  const out = it.outbound, back = it.inbound;
  if (!Number.isFinite(Number(it.price)) || !out || !out.segments || !out.segments.length) return null;
  if (returnDate && (!back || !back.segments || !back.segments.length)) return null;
  if (!/^https:\/\//.test(it.bookingUrl || "")) return null;
  const first = out.segments[0], last = out.segments[out.segments.length - 1];
  return {
    price: Math.round(Number(it.price)),
    currency: "EUR",
    nonStop: out.segments.length === 1 && (!back || back.segments.length === 1),
    durationMinutes: out.durationSeconds ? Math.round(out.durationSeconds / 60) : null,
    origin: first.from,
    destination: last.to,
    arrivesAt: last.arrivalTime,                    // local time at the destination
    returnDepartsAt: back ? back.segments[0].departureTime : null,
    airlineCode: first.carrier,
    airline: first.carrierName || null,
    link: it.bookingUrl,
    ignavId: null
  };
}

async function kiwiLeg({ origins, destination, departDate, returnDate, nonStop, deadline }) {
  if (!enabled()) return [];
  // One call per traveler: Kiwi takes a comma list of airport codes (IST,SAW).
  const calls = [origins.slice(0, 2).join(",")].map((from) => {
    const args = { flyFrom: from, flyTo: destination, departureDate: dmy(departDate), adults: 1, currency: "EUR", sort: "price" };
    if (returnDate) args.returnDate = dmy(returnDate);
    if (nonStop) args.max_sector_stopovers = 0;
    return search(args, deadline).then((j) => (j.itineraries || []).map((it) => toLeg(it, returnDate)).filter(Boolean));
  });
  const settled = await Promise.allSettled(calls);
  settled.filter((x) => x.status === "rejected").forEach((x) => console.error("[kiwi]", x.reason && x.reason.message));
  return settled.flatMap((x) => (x.status === "fulfilled" ? x.value : []));
}

module.exports = { kiwiLeg, enabled, search };
