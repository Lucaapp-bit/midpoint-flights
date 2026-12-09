// Temporary end-to-end diagnostic: GET /api/mp-test?a=MXP&b=IST
const handler = require("./meeting-points.js");
const { search, kiwiLeg } = require("./_kiwi.js");
const { getAirport } = require("./_airports.js");
module.exports = async (req, res) => {
  const q = req.query || {};
  if (q.seq) {
    const pairs = [["MXP","PRG"],["MXP","BUD"],["IST","PRG"],["IST","VIE"],["LHR","PRG"],["MXP","VIE"],["IST","BUD"],["LHR","BUD"]];
    const one = async ([f, t]) => { const t0 = Date.now(); try { const j = await search({ flyFrom: f, flyTo: t, departureDate: "08/01/2027", returnDate: "11/01/2027", adults: 1, currency: "EUR", sort: "price" }, Date.now() + 40000); return `${f}-${t} ok ${Date.now() - t0}ms`; } catch (e) { return `${f}-${t} ERR ${e.message} ${Date.now() - t0}ms`; } };
    const seq = []; for (const x of pairs.slice(0, 4)) seq.push(await one(x));
    const par = await Promise.all(pairs.slice(4).map(one));
    return res.status(200).json({ seq, par });
  }
  if (q.raw) {
    const dep = q.to || "PRG", t0 = Date.now(), d = { from: q.f || (getAirport(q.a || "MXP") || {}).city, to: q.t || (getAirport(dep) || {}).city };
    try {
      const j = await search({ flyFrom: d.from, flyTo: d.to, departureDate: "08/01/2027", returnDate: "11/01/2027", adults: 1, currency: "EUR", sort: "price" }, Date.now() + 40000);
      d.n = (j.itineraries || []).length; d.err = j.error || null; d.head = JSON.stringify(j).slice(0, 300);
      d.legs = (await kiwiLeg({ origins: [q.a || "MXP"], destination: dep, departDate: "2027-01-08", returnDate: "2027-01-11", deadline: Date.now() + 40000 })).length;
    } catch (e) { d.exc = String(e && e.message); }
    return res.status(200).json({ ms: Date.now() - t0, ...d });
  }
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
