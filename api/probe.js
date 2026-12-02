// TEMPORARY diagnostic: times one Amadeus search and summarises the answer. Preview deployments only.
module.exports = async (req, res) => {
  if (process.env.VERCEL_ENV !== "preview") return res.status(404).json({ error: "not found" });
  const q = req.query || {};
  const p = new URLSearchParams({
    origins: q.r ? `${q.from},${q.to}` : q.from, destinations: q.r ? `${q.to},${q.from}` : q.to,
    dates: q.r ? `${q.d},${q.r}` : q.d, locale: "it-IT", flow: "NETWORK", adults: "1",
    travel_class: "ECONOMY", currency: "EUR", nonstop: q.nonstop === "1" ? "true" : "false"
  });
  if (q.n) p.set("number_of_results", q.n);
  if (q.inc) p.set("include_merchants", q.inc);
  if (q.exc) p.set("exclude_merchants", q.exc);
  const t0 = Date.now();
  const out = { query: Object.fromEntries(p) };
  try {
    const r = await fetch(`${process.env.AMADEUS_GATEWAY_URL || "https://api.amadeus.com"}/api/v3/search/?${p}`, {
      headers: { "X-API-Key": process.env.AMADEUS_API_KEY, Accept: "application/json" },
      signal: AbortSignal.timeout(Number(q.t) || 28000)
    });
    out.status = r.status; out.ms = Date.now() - t0;
    const text = await r.text(); out.bytes = text.length;
    let j; try { j = JSON.parse(text); } catch { out.body = text.slice(0, 300); return res.status(200).json(out); }
    const results = j.results || [];
    out.count = results.length; out.errors = j.errors || j.message || null;
    out.merchants = {}; out.currencies = {}; out.noLink = 0; out.badShape = 0;
    for (const o of results) {
      out.merchants[o.merchant] = (out.merchants[o.merchant] || 0) + 1;
      const c = o.fare && o.fare.currency; out.currencies[c] = (out.currencies[c] || 0) + 1;
      if (!o.deep_link) out.noLink++;
      if (!o.bounds || o.bounds.some(b => !b.flights || !b.flights.length) || !(o.fare && o.fare.itinerary_price)) out.badShape++;
    }
    const sorted = results.map(o => ({ m: o.merchant, p: o.fare && o.fare.itinerary_price && o.fare.itinerary_price.total_fare, c: o.fare && o.fare.currency,
      legs: (o.bounds || []).map(b => `${b.flights[0].origin.airport}-${b.flights[b.flights.length - 1].destination.airport} ${b.flights.length - 1}st ${b.flights[0].departs_at}`) }))
      .sort((a, b) => a.p - b.p);
    out.cheapest = sorted.slice(0, 4);
    out.keys = Object.keys(j);
  } catch (e) { out.ms = Date.now() - t0; out.exception = e.message; }
  res.status(200).json(out);
};
