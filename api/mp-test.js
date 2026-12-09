// Temporary end-to-end diagnostic: GET /api/mp-test?a=MXP&b=IST
const handler = require("./meeting-points.js");
module.exports = async (req, res) => {
  const q = req.query || {};
  const t0 = Date.now();
  const out = { status: 0, body: null };
  const fake = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; }, setHeader() {}, end() {} };
  try {
    await handler({ method: "POST", body: { origins: [[q.a || "MXP"], [q.b || "IST"]], departDate: "2027-01-08", returnDate: "2027-01-11", limit: 5 } }, fake);
  } catch (e) { out.error = String(e && e.message); }
  const b = out.body || {};
  res.status(200).json({ ms: Date.now() - t0, status: out.status, error: out.error || b.error || null, count: b.count, miss: b.miss, partial: b.partial,
    top: (b.results || []).slice(0, 5).map((r) => ({ city: r.destination && r.destination.city, total: r.total, legs: (r.travelers || []).map((t) => `${t.airline || "?"} ${t.price}`) })) });
};
