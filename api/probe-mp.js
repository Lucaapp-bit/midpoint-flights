// TEMPORARY, preview only: GET wrapper to run a real search.
const mp = require("./meeting-points.js");
module.exports = async (req, res) => {
  if (process.env.VERCEL_ENV === "production") return res.status(404).end();
  const q = req.query, t = Date.now();
  const out = { status: 200, body: null };
  await mp({ method: "POST", body: { originA: q.a.split(","), originB: q.b.split(","), departDate: q.d, returnDate: q.r || null, nonStop: q.n === "1", limit: 8 } },
    { setHeader() {}, status(c) { out.status = c; return this; }, json(j) { out.body = j; } });
  const b = out.body || {};
  res.json({ status: out.status, ms: Date.now() - t, count: b.count, searched: b.searched, partial: b.partial, miss: b.miss, error: b.error,
    top: (b.results || []).map(r => ({ c: r.destination.city, t: r.total, a: [r.travelerA.price, r.travelerA.airline, r.travelerA.origin, !!r.travelerA.link], b: [r.travelerB.price, r.travelerB.airline, r.travelerB.origin, !!r.travelerB.link] })) });
};
