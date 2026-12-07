const { getAirport, distanceKm, primaryAirports, itCity, itCountry } = require("./_airports.js");
const { priceLeg, providerName, isTestMode } = require("./_providers.js");
const { farePerDestination, CITY_CODES } = require("./_travelpayouts.js");
const { amadeusLeg, addAirlineNames, pickPair, mergeLegs } = require("./_amadeus.js");

const MAX_ORIGINS = 6;
const REAL_CANDIDATES = 16;
const { ignavLeg, addLinks, enabled: ignavOn } = require("./_ignav.js");
const AMADEUS_POOL = 36; // ranked list for Amadeus: priced in order, stops once TARGET_RESULTS found
const TARGET_RESULTS = 8; // cities priced with a live provider (each costs real API calls)
const REAL_DEADLINE_MS = 50000; // stay under the function limit and return what we have

// Rank every city as a meeting point by geography alone: close to both
// travelers, balanced between them, and well connected. Used to decide which
// few cities are worth a (slow, metered) real fare lookup.
function pickCandidates(destinations, codesA, codesB, n, hubBonus = 400) {
  const A = codesA.map(getAirport);
  const B = codesB.map(getAirport);
  const near = (d, list) => Math.min(...list.map((o) => distanceKm(o, d)));
  const scored = destinations.map((d) => {
    const da = near(getAirport(d), A);
    const db = near(getAirport(d), B);
    const ap = getAirport(d);
    // average trip length, plus a penalty for lopsided trips, hub bonus
    const score = (da + db) / 2 + Math.abs(da - db) * 0.6 - (ap.hub ? hubBonus : 0);
    return { d, da, db, score };
  });
  return scored
    .filter((x) => x.da > 250 && x.db > 250)
    .sort((x, y) => x.score - y.score)
    .slice(0, n)
    .map((x) => x.d);
}

// Accepts "MXP" or ["MXP","LIN","BGY"]; returns a de-duplicated list of codes.
function toCodes(v) {
  const arr = Array.isArray(v) ? v : [v];
  return [...new Set(arr.filter(Boolean).map((c) => String(c).trim().toUpperCase()))];
}

// Cheapest fare among all the airports the traveler is willing to leave from.
async function cheapestLeg(origins, destination, opts) {
  const legs = await Promise.all(
    origins.map((origin) => priceLeg({ origin, destination, ...opts }))
  );
  let best = null;
  for (const l of legs) {
    if (l && (!best || l.price < best.price)) best = l;
  }
  return best;
}

function buildResult(dest, fa, fb) {
  const airport = getAirport(dest);
  const total = fa.price + fb.price;
  const diff = Math.abs(fa.price - fb.price);
  const fairness = total === 0 ? 1 : 1 - diff / total;
  return {
    destination: { code: dest, city: itCity(airport.city), country: itCountry(airport.country) },
    travelerA: fa,
    travelerB: fb,
    total,
    currency: fa.currency,
    priceDiff: diff,
    fairness: Number(fairness.toFixed(2)),
    combinedDurationMinutes: (fa.durationMinutes || 0) + (fb.durationMinutes || 0),
    bothNonStop: fa.nonStop && fb.nonStop
  };
}

// Travelpayouts answers per origin with every destination at once.
async function bulkSearch(codesA, codesB, originCities, opts) {
  const resolve = (code) => {
    const a = getAirport(code) || primaryAirports().find((x) => x.city === CITY_CODES[code]);
    return a && !originCities.has(a.city) ? a.code : null;
  };
  const run = async (o) => {
    const [ma, mb] = await Promise.all([farePerDestination(codesA, o), farePerDestination(codesB, o)]);
    const out = new Map();
    for (const [code, fa] of ma) {
      const fb = mb.get(code);
      const dest = fb && resolve(code);
      if (dest && !out.has(dest)) out.set(dest, [fa, fb]);
    }
    return { out, found: ma.size + mb.size };
  };
  let r = await run(opts);
  // Cached fares are sparse for one exact day: widen to the whole month.
  if (r.out.size < 6 && /^\d{4}-\d{2}-\d{2}$/.test(opts.departDate)) {
    const wide = { ...opts, departDate: opts.departDate.slice(0, 7),
      returnDate: opts.returnDate ? opts.returnDate.slice(0, 7) : undefined };
    const r2 = await run(wide);
    if (r2.out.size > r.out.size) r = { ...r2, widened: true };
  }
  return r;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Usa POST." });
  }

  let body;
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  } catch (e) {
    return res.status(400).json({ error: "Body JSON non valido." });
  }
  const {
    originA,
    originB,
    departDate,
    returnDate,
    nonStop = false,
    maxTotalBudget = null,
    maxArrivalGapMinutes = null,
    maxCandidates = null,
    limit = 12
  } = body;

  const codesA = toCodes(originA);
  const codesB = toCodes(originB);

  if (!codesA.length || !codesB.length || !departDate) {
    return res.status(400).json({ error: "Servono originA, originB e departDate." });
  }
  if (codesA.length > MAX_ORIGINS || codesB.length > MAX_ORIGINS) {
    return res.status(400).json({ error: "Troppi aeroporti di partenza." });
  }
  if (![...codesA, ...codesB].every((c) => getAirport(c))) {
    return res.status(400).json({ error: "Aeroporto di partenza non valido." });
  }

  const cityOf = (c) => getAirport(c).city;
  const citiesA = new Set(codesA.map(cityOf));
  const citiesB = new Set(codesB.map(cityOf));
  if ([...citiesA].some((c) => citiesB.has(c))) {
    return res.status(400).json({ error: "Le due città devono essere diverse." });
  }

  // One candidate destination per city (its primary airport), excluding the origin cities.
  const originCities = new Set([...citiesA, ...citiesB]);
  const provider = providerName();

  if (provider === "travelpayouts") {
    try {
      const { out, widened } = await bulkSearch(codesA, codesB, originCities, { departDate, returnDate, nonStop });
      const results = [];
      for (const [dest, [fa, fb]] of out) {
        const r = buildResult(dest, fa, fb);
        if (maxTotalBudget && r.total > Number(maxTotalBudget)) continue;
        results.push(r);
      }
      results.sort((x, y) => x.total - y.total || y.fairness - x.fairness ||
        x.combinedDurationMinutes - y.combinedDurationMinutes);
      return res.status(200).json({
        count: results.length, provider, real: true, cached: true, widened: !!widened,
        searched: results.length, considered: results.length, partial: false,
        results: results.slice(0, Number(limit))
      });
    } catch (e) {
      console.error("[meeting-points]", e.message);
      return res.status(502).json({ error: "Il servizio dei prezzi non risponde. Riprova tra poco." });
    }
  }

  let destinations = primaryAirports()
    .filter((a) => !originCities.has(a.city))
    .map((a) => a.code);

  const real = provider !== "mock";
  const considered = destinations.length;
  // A flexible-dates scan asks for fewer cities per date to keep each call short.
  const amadeus = provider === "amadeus";
  const cap = amadeus ? AMADEUS_POOL : REAL_CANDIDATES;
  const nCand = Math.min(cap, Math.floor(Number(maxCandidates)) || cap);
  // Amadeus only answers for big carriers (AZ, BA, TU, UA): their hubs come first.
  if (real) destinations = pickCandidates(destinations, codesA, codesB, nCand, amadeus ? 1500 : 400);
  const stopEarly = amadeus && !Number(maxCandidates);
  const maxGap = Number(maxArrivalGapMinutes) > 0 ? Number(maxArrivalGapMinutes) : null;
  // Amadeus searches every airline per call and is rate limited: go gentler.
  const CONCURRENCY = amadeus ? 15 : real ? 6 : 24;
  const startedAt = Date.now();
  let timedOut = false;
  const legOpts = { departDate, returnDate, nonStop };
  const results = [];
  let cursor = 0;

  let failure = null;
  let priced = 0; // cities where both lookups completed
  const miss = { noFlights: 0, noSync: 0, overBudget: 0, failed: 0 };

  const worker = async () => {
    while (cursor < destinations.length) {
      if (real && Date.now() - startedAt > REAL_DEADLINE_MS) { timedOut = true; return; }
      if (stopEarly && results.length >= TARGET_RESULTS) return;
      const dest = destinations[cursor++];
      let fa, fb, gaps = {};
      if (amadeus) {
        const opts = { ...legOpts, destination: dest, deadline: startedAt + REAL_DEADLINE_MS };
        try {
          // Amadeus (traditional airlines, live links) + Ignav (low cost, Turkish Airlines).
          const both = (origins) => Promise.allSettled([amadeusLeg({ ...opts, origins }), ignavLeg({ ...opts, origins })])
            .then(([am, ig]) => {
              if (am.status === "rejected" && !(ig.value || []).length) throw am.reason;
              return mergeLegs(am.value || [], ig.value || []);
            });
          const [ca, cb] = await Promise.all([both(codesA), both(codesB)]);
          const pair = ca.length && cb.length ? pickPair(ca, cb, maxGap) : null;
          if (!pair) { if (ca.length && cb.length) miss.noSync++; else miss.noFlights++; }
          if (pair) {
            fa = pair.fa; fb = pair.fb;
            gaps = { arrivalGapMinutes: pair.arrivalGapMinutes, returnGapMinutes: pair.returnGapMinutes };
          }
        } catch (e) {
          console.error("[amadeus]", dest, e.message);
          failure = e;
          miss.failed++;
          // A rejected or missing key fails every call: stop here.
          if (e.status === 400 || e.status === 401 || e.status === 403) cursor = destinations.length;
          continue;
        }
      } else {
        [fa, fb] = await Promise.all([
          cheapestLeg(codesA, dest, legOpts),
          cheapestLeg(codesB, dest, legOpts)
        ]);
      }
      priced++;
      if (!fa || !fb) continue;

      const total = fa.price + fb.price;
      if (maxTotalBudget && total > Number(maxTotalBudget)) { miss.overBudget++; continue; }

      const airport = getAirport(dest);
      const diff = Math.abs(fa.price - fb.price);
      const fairness = total === 0 ? 1 : 1 - diff / total;

      results.push({
        destination: { code: dest, city: itCity(airport.city), country: itCountry(airport.country) },
        travelerA: fa,
        travelerB: fb,
        total,
        currency: fa.currency,
        priceDiff: diff,
        fairness: Number(fairness.toFixed(2)),
        combinedDurationMinutes: (fa.durationMinutes || 0) + (fb.durationMinutes || 0),
        bothNonStop: fa.nonStop && fb.nonStop,
        ...gaps
      });
    }
  };

  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  } catch (e) {
    return res.status(500).json({ error: "Errore nel calcolo dei prezzi." });
  }

  if (failure && !priced) {
    return res.status(502).json({ error: "Il servizio dei prezzi non risponde. Riprova tra poco." });
  }

  results.sort(
    (x, y) =>
      x.total - y.total ||
      y.fairness - x.fairness ||
      x.combinedDurationMinutes - y.combinedDurationMinutes
  );
  const top = results.slice(0, Number(limit));
  if (amadeus) {
    const legs = top.flatMap((r) => [r.travelerA, r.travelerB]);
    await Promise.all([addAirlineNames(legs, Date.now() + 3000), ignavOn() ? addLinks(legs, Date.now() + 6000) : null]);
  }

  res.status(200).json({
    count: results.length,
    provider,
    real: real && !isTestMode(),
    searched: Math.min(cursor, destinations.length),
    considered,
    partial: (timedOut || !!failure) && !results.length,
    miss,
    results: top
  });
};
