// Amadeus Travel Builder APIs — live offers with airline booking links.
// Env: AMADEUS_API_KEY (secret, server side only), AMADEUS_GATEWAY_URL (optional)
const { getAirport, AIRPORTS } = require("./_airports.js");
const { CITY_CODES } = require("./_travelpayouts.js");

const gateway = () => process.env.AMADEUS_GATEWAY_URL || "https://api.amadeus.com";
const TIMEOUT_MS = 12000;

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

function cheapestOffer(results, nonStop) {
  let best = null;
  for (const o of results) {
    const price = Number(o.fare && o.fare.itinerary_price && o.fare.itinerary_price.total_fare);
    // Totals are only comparable in one currency.
    if (!Number.isFinite(price) || o.fare.currency !== "EUR") continue;
    if (!o.bounds || !o.bounds.length || o.bounds.some((b) => !b.flights || !b.flights.length)) continue;
    if (nonStop && !o.bounds.every(isNonStop)) continue;
    if (!best || price < best.price) best = { price, offer: o };
  }
  if (!best) return null;
  const { offer } = best;
  const out = offer.bounds[0];
  return {
    price: Math.round(best.price),
    currency: "EUR",
    nonStop: offer.bounds.every(isNonStop),
    durationMinutes: boundMinutes(out),
    origin: out.flights[0].origin.airport,
    destination: out.flights[out.flights.length - 1].destination.airport,
    airlineCode: offer.merchant,
    link: /^https?:\/\//i.test(offer.deep_link || "") ? offer.deep_link : null
  };
}

// Cheapest leg from one traveler's airports to a destination city.
// -> leg, or null when there is no fare. Throws AmadeusError when calls fail.
async function amadeusLeg({ origins, destination, departDate, returnDate, nonStop, deadline }) {
  const to = destinationTerm(destination);
  const searches = originTerms(origins).map(async (from) => {
    const params = {
      origins: returnDate ? `${from},${to}` : from,
      destinations: returnDate ? `${to},${from}` : to,
      dates: returnDate ? `${departDate},${returnDate}` : departDate,
      locale: "it-IT", flow: "NETWORK", adults: "1", travel_class: "ECONOMY",
      currency: "EUR", nonstop: String(!!nonStop), number_of_results: "20"
    };
    const json = await get("/api/v3/search/", params, deadline);
    return cheapestOffer(json.results || [], nonStop);
  });
  const settled = await Promise.allSettled(searches);
  let best = null;
  for (const s of settled) {
    if (s.status === "fulfilled" && s.value && (!best || s.value.price < best.price)) best = s.value;
  }
  const failed = settled.find((s) => s.status === "rejected");
  if (!best && failed) throw failed.reason;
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
    for (const l of legs) if (names.has(l.airlineCode)) l.airline = names.get(l.airlineCode);
  } catch (e) {
    console.error("[amadeus airlines]", e.message);
  }
}

module.exports = { amadeusLeg, addAirlineNames };
