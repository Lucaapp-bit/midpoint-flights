// Diagnostic: GET /api/kiwi-test?from=Istanbul&to=Budapest&d=2027-01-08&r=2027-01-11
const { search } = require("./_kiwi.js");
const dmy = (iso) => iso.split("-").reverse().join("/");
module.exports = async (req, res) => {
  const q = req.query || {};
  const t0 = Date.now();
  try {
    const j = await search({ flyFrom: q.from || "Istanbul", flyTo: q.to || "Budapest", departureDate: dmy(q.d || "2027-01-08"), returnDate: dmy(q.r || "2027-01-11"), adults: 1, currency: "EUR", sort: "price" }, Date.now() + 40000);
    const s = JSON.stringify(j);
    res.status(200).json({ ms: Date.now() - t0, keys: Object.keys(j), n: (j.itineraries || []).length, error: j.error || null, head: s.slice(0, 600) });
  } catch (e) {
    res.status(200).json({ ms: Date.now() - t0, error: String(e && e.message) });
  }
};
