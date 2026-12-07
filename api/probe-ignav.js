// TEMPORARY probe, preview only: which carriers does Ignav return?
module.exports = async (req, res) => {
  if (process.env.VERCEL_ENV === "production") return res.status(404).end();
  const { from, to, d, r, stops } = req.query;
  const t = Date.now();
  const body = { origin: from, destination: to, departure_date: d, return_date: r, adults: 1, market: "IT" };
  if (stops !== undefined) body.max_stops = Number(stops);
  try {
    const x = await fetch("https://ignav.com/api/fares/round-trip", {
      method: "POST", headers: { "X-Api-Key": process.env.IGNAV_API_KEY, "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(25000)
    });
    const text = await x.text();
    let j; try { j = JSON.parse(text); } catch { return res.json({ status: x.status, ms: Date.now() - t, raw: text.slice(0, 300) }); }
    const its = j.itineraries || [];
    const carriers = {};
    its.forEach(i => { const c = i.outbound && i.outbound.carrier; carriers[c] = (carriers[c] || 0) + 1; });
    if (req.query.raw) return res.json({ first: its[0], ms: Date.now() - t });
    res.json({ status: x.status, ms: Date.now() - t, count: its.length, carriers, keys: Object.keys(j),
      cheapest: its.slice(0, 3).map(i => ({ p: i.price, c: i.outbound && i.outbound.carrier, seg: (i.outbound.segments || []).map(s => s.marketing_carrier_code + s.flight_number) })),
      err: j.error || j.message || undefined });
  } catch (e) { res.json({ error: String(e.message), ms: Date.now() - t }); }
};
