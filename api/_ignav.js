// Ignav fares: adds low-cost carriers (Ryanair, easyJet, Wizz Air, Pegasus...)
// and Turkish Airlines, which Amadeus does not return. Key: IGNAV_API_KEY (server only).
const { listCities } = require("./_airports.js");

const BASE = "https://ignav.com/api";
const CANDIDATES = 6;
const MAX_ORIGINS = 3;      // airports per traveler
const MAX_DESTINATIONS = 2; // airports per destination city
const TIMEOUT_MS = 20000;

const enabled = () => !!process.env.IGNAV_API_KEY;

let cityCodes = null;
function airportsOfCity(code) {
  if (!cityCodes) {
    cityCodes = new Map();
    for (const c of listCities()) for (const k of c.codes) cityCodes.set(k, c.codes);
  }
  return cityCodes.get(code) || [code];
}

async function post(path, body, deadline) {
  const ms = Math.min(TIMEOUT_MS, deadline - Date.now());
  if (ms <= 500) throw new Error("deadline");
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "X-Api-Key": process.env.IGNAV_API_KEY, "content-type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ms)
  });
  if (!r.ok) {
    const e = new Error(`Ignav ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return r.json();
}

function toLeg(it, returnDate) {
  const out = it.outbound, back = it.inbound;
  if (!it.price || it.price.currency !== "EUR" || !Number.isFinite(Number(it.price.amount))) return null;
  if (!out || !out.segments || !out.segments.length) return null;
  if (returnDate && (!back || !back.segments || !back.segments.length)) return null;
  const first = out.segments[0], last = out.segments[out.segments.length - 1];
  return {
    price: Math.round(Number(it.price.amount)),
    currency: "EUR",
    nonStop: out.segments.length === 1 && (!back || back.segments.length === 1),
    durationMinutes: out.duration_minutes || null,
    origin: first.departure_airport,
    destination: last.arrival_airport,
    arrivesAt: last.arrival_time_utc,                       // UTC: only used to compare arrivals
    returnDepartsAt: back ? back.segments[0].departure_time_utc : null,
    airlineCode: first.marketing_carrier_code,
    airline: out.carrier || null,
    link: null,
    ignavId: it.ignav_id || null
  };
}

// Cheapest offers for one traveler (all airports of the city) to one destination city.
// Never throws: Amadeus still answers when this fails.
async function ignavLeg({ origins, destination, departDate, returnDate, nonStop, deadline }) {
  if (!enabled()) return [];
  const from = origins.slice(0, MAX_ORIGINS);
  const to = airportsOfCity(destination).slice(0, MAX_DESTINATIONS);
  const calls = [];
  for (const o of from) for (const d of to) {
    if (o === d) continue;
    const body = { origin: o, destination: d, departure_date: departDate, adults: 1, market: "IT" };
    if (returnDate) body.return_date = returnDate;
    if (nonStop) body.max_stops = 0;
    calls.push(post(returnDate ? "/fares/round-trip" : "/fares/one-way", body, deadline)
      .then((j) => (j.itineraries || []).map((it) => toLeg(it, returnDate)).filter(Boolean)));
  }
  const settled = await Promise.allSettled(calls);
  settled.filter((x) => x.status === "rejected").forEach((x) => console.error("[ignav]", x.reason && x.reason.message));
  return settled.flatMap((x) => (x.status === "fulfilled" ? x.value : []));
}

// Booking link of an offer (the airline's own site when available).
async function addLinks(legs, deadline) {
  await Promise.all(legs.filter((l) => l.ignavId && !l.link).map(async (l) => {
    try {
      const j = await post("/fares/booking-links", { ignav_id: l.ignavId }, deadline);
      const links = (j.booking_options || []).flatMap((o) => o.links || []).filter((k) => /^https?:\/\//i.test(k.url || ""));
      links.sort((a, b) => (/airline/i.test(b.provider_type || "") - /airline/i.test(a.provider_type || "")) ||
        (Number(a.price && a.price.amount) || 1e9) - (Number(b.price && b.price.amount) || 1e9));
      if (links[0]) l.link = links[0].url;
    } catch (e) {
      console.error("[ignav links]", e.message);
    }
  }));
}

module.exports = { ignavLeg, addLinks, enabled };
