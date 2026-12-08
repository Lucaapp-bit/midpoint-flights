// Amadeus Travel Builder APIs — live offers with airline booking links.
// Env: AMADEUS_API_KEY (secret, server side only), AMADEUS_GATEWAY_URL (optional)
const { getAirport, AIRPORTS } = require("./_airports.js");
const { CITY_CODES } = require("./_travelpayouts.js");

const gateway = () => process.env.AMADEUS_GATEWAY_URL || "https://api.amadeus.com";
const TIMEOUT_MS = 12000;
const CANDIDATES = 6; // offers kept per traveler and city

// Errors that mean "the service is unusable", as opposed to "no fare on this route".
class AmadeusError extends Error {
  constructor(status) { super(`amadeus ${status}`); this.status = status; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path, params, deadline) {
  // Retry 429 with backoff and 500 once, never past the deadline.
  for (let attempt = 0; ; attempt++) {
    const left = Math.min(TIMEOUT_MS, deadline - Date.now());
    if (left <= 0) throw new AmadeusError("timeout");
    const res = await fetch(`${gateway()}${path}?${new URLSearchParams(params)}`, {
      headers: { "X-API-Key": process.env.AMADEUS_API_KEY, Accept: "application/json" },
      signal: AbortSignal.timeout(left)
    });
    if (res.ok) return res.json();
    const retry = (res.status === 429 && attempt < 2) || (res.status >= 500 && attempt < 1);
    const wait = 700 * 2 ** attempt;
    if (!retry || Date.now() + wait >= deadline) throw new AmadeusError(res.status);
    await sleep(wait);
  }
}

// When the traveler picked every airport of a city that has a city code, one
// search with that code covers them all. Returns null otherwise.
function cityCode(codes) {
  if (codes.length < 2) return null;
  const city = getAirport(codes[0]).city;
  const all = AIRPORTS.filter((a) => a.city === city).map((a) => a.code);
  if (all.length !== codes.length || !all.every((c) => codes.includes(c))) return null;
  return Object.keys(CITY_CODES).find((k) => CITY_CODES[k] === city) || null;
}

// Search terms for one side: a city code, or each airport restricted with "+".
function originTerms(codes) {
  const city = cityCode(codes);
  return city ? [city] : codes.map((c) => `${c}+`);
}

// A destination means the whole city.
function destinationTerm(code) {
  const city = getAirport(code).city;
  return Object.keys(CITY_CODES).find((k) => CITY_CODES[k] === city) || code;
}

const isNonStop = (bound) => bound.flights.length === 1 && !(bound.flights[0].stops || []).length;

// Elapsed time from first departure to last arrival (offsets included).
function boundMinutes(bound) {
  const first = bound.flights[0], last = bound.flights[bound.flights.length - 1];
  const m = Math.round((Date.parse(last.arrives_at) - Date.parse(first.departs_at)) / 60000);
  return Number.isFinite(m) ? m : null;
}

// Up to `n` cheapest distinct offers (different arrival times), cheapest first.
// Several are kept so two travelers can be matched on arrival time.
function cheapestOffers(results, nonStop, n) {
  const legs = [];
  for (const o of results) {
    const price = Number(o.fare && o.fare.itinerary_price && o.fare.itinerary_price.total_fare);
    // Totals are only comparable in one currency.
    if (!Number.isFinite(price) || o.fare.currency !== "EUR") continue;
    if (!o.bounds || !o.bounds.length || o.bounds.some((b) => !b.flights || !b.flights.length)) continue;
    if (nonStop && !o.bounds.every(isNonStop)) continue;
    const out = o.bounds[0], back = o.bounds[1];
    const last = out.flights[out.flights.length - 1];
    legs.push({
      price: Math.round(price),
      currency: "EUR",
      nonStop: o.bounds.every(isNonStop),
      durationMinutes: boundMinutes(out),
      origin: out.flights[0].origin.airport,
      destination: last.destination.airport,
      arrivesAt: last.arrives_at, // local time with offset, shown as returned
      returnDepartsAt: back ? back.flights[0].departs_at : null,
      airlineCode: o.merchant,
      link: /^https?:\/\//i.test(o.deep_link || "") ? o.deep_link : null
    });
  }
  return dedupe(legs, n);
}

function dedupe(legs, n) {
  legs.sort((x, y) => x.price - y.price);
  const seen = new Set(), out = [];
  for (const l of legs) {
    const k = `${l.origin}|${l.arrivesAt}|${l.returnDepartsAt}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
    if (out.length >= n) break;
  }
  return out;
}

// Cheapest offers from one traveler's airports to a destination city.
// -> array of legs (empty when there is no fare). Throws AmadeusError when calls fail.
async function amadeusLeg({ origins, destination, departDate, returnDate, nonStop, deadline }) {
  const to = destinationTerm(destination);
  const searches = originTerms(origins).map(async (from) => {
    const params = {
      origins: returnDate ? `${from},${to}` : from,
      destinations: returnDate ? `${to},${from}` : to,
      dates: returnDate ? `${departDate},${returnDate}` : departDate,
      locale: "it-IT", flow: "NETWORK", adults: "1", travel_class: "ECONOMY",
      currency: "EUR", nonstop: String(!!nonStop), number_of_results: "10",
      // MS and SV answer in 12-14 s (often with nothing) and slow every search down.
      exclude_merchants: "MS,SV"
    };
    const json = await get("/api/v3/search/", params, deadline);
    return cheapestOffers(json.results || [], nonStop, CANDIDATES);
  });
  const settled = await Promise.allSettled(searches);
  const legs = settled.flatMap((x) => (x.status === "fulfilled" ? x.value : []));
  const failed = settled.find((x) => x.status === "rejected");
  if (!legs.length && failed) throw failed.reason;
  return dedupe(legs, CANDIDATES);
}

const gapMinutes = (x, y) => {
  const d = Math.abs(Date.parse(x) - Date.parse(y)) / 60000;
  return Number.isFinite(d) ? Math.round(d) : null;
};

// Cheapest pair of offers; with maxGap, only pairs whose arrivals at the
// destination are at most maxGap minutes apart.
function pickPair(candsA, candsB, maxGap) {
  let best = null;
  for (const a of candsA) for (const b of candsB) {
    const arrival = gapMinutes(a.arrivesAt, b.arrivesAt);
    if (maxGap != null && (arrival == null || arrival > maxGap)) continue;
    const ret = a.returnDepartsAt && b.returnDepartsAt ? gapMinutes(a.returnDepartsAt, b.returnDepartsAt) : null;
    const total = a.price + b.price;
    const rank = arrival == null ? Infinity : arrival;
    if (!best || total < best.total || (total === best.total && rank < best.rank)) {
      best = { fa: a, fb: b, total, rank, arrivalGapMinutes: arrival, returnGapMinutes: ret };
    }
  }
  return best;
}

// Cheapest combination with one offer per traveler (any number of travelers);
// with maxGap, all arrivals at the destination must fall within maxGap minutes.
function pickCombo(lists, maxGap) {
  if (lists.some((l) => !l.length)) return null;
  let best = null;
  const walk = (i, chosen) => {
    if (i === lists.length) {
      const times = chosen.map((l) => Date.parse(l.arrivesAt));
      const spread = times.every(Number.isFinite) ? Math.round((Math.max(...times) - Math.min(...times)) / 60000) : null;
      if (maxGap != null && (spread == null || spread > maxGap)) return;
      const rets = chosen.map((l) => Date.parse(l.returnDepartsAt));
      const retGap = rets.every(Number.isFinite) ? Math.round((Math.max(...rets) - Math.min(...rets)) / 60000) : null;
      const total = chosen.reduce((s, l) => s + l.price, 0);
      const rank = spread == null ? Infinity : spread;
      if (!best || total < best.total || (total === best.total && rank < best.rank)) {
        best = { legs: chosen.slice(), total, rank, arrivalGapMinutes: spread, returnGapMinutes: retGap };
      }
      return;
    }
    for (const l of lists[i]) { chosen.push(l); walk(i + 1, chosen); chosen.pop(); }
  };
  walk(0, []);
  return best;
}

// Adds airline names to legs, in one batched lookup. Names are optional:
// on failure the legs keep only the code.
async function addAirlineNames(legs, deadline) {
  const codes = [...new Set(legs.map((l) => l.airlineCode).filter(Boolean))];
  if (!codes.length) return;
  try {
    const json = await get("/v1/reference-data/airlines", { airlineCodes: codes.join(",") }, deadline);
    const names = new Map((json.data || [])
      .filter((a) => a.businessName && a.businessName !== "UNDEFINED")
      .map((a) => [a.iataCode, a.businessName]));
    for (const l of legs) if (!l.airline && names.has(l.airlineCode)) l.airline = names.get(l.airlineCode);
  } catch (e) {
    console.error("[amadeus airlines]", e.message);
  }
}

// Offers from several sources, cheapest first, one per distinct itinerary.
const mergeLegs = (...lists) => dedupe(lists.flat(), CANDIDATES);

module.exports = { amadeusLeg, addAirlineNames, pickPair, pickCombo, mergeLegs };
