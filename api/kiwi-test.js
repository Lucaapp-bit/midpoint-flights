// Diagnostic: GET /api/kiwi-test?from=IST&to=BUD&d=2027-01-08&r=2027-01-11
const { kiwiLeg } = require("./_kiwi.js");
module.exports = async (req, res) => {
  const q = req.query || {};
  const t0 = Date.now();
  try {
    const legs = await kiwiLeg({ origins: [q.from || "IST"], destination: q.to || "BUD", departDate: q.d || "2027-01-08", returnDate: q.r || "2027-01-11", deadline: Date.now() + 40000 });
    res.status(200).json({ ms: Date.now() - t0, count: legs.length, first: legs.slice(0, 3) });
  } catch (e) {
    res.status(200).json({ ms: Date.now() - t0, error: String(e && e.message) });
  }
};
