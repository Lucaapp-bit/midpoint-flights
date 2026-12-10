// Weather and things to do for one destination.
// Weather: Open-Meteo (free, no key). Activities: Amadeus top-activities.
const { getAirport } = require("./_airports.js");

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (d) => new Date(d + "T00:00:00Z");
const iso = (d) => d.toISOString().slice(0, 10);

async function weather(lat, lon, from, to) {
  const days = (day(from) - Date.now()) / 864e5;
  let start = from, end = to, typical = false, host = "api.open-meteo.com/v1/forecast";
  if (days > 14) { // beyond the forecast: same dates last year
    const a = day(from), b = day(to);
    a.setUTCFullYear(a.getUTCFullYear() - 1); b.setUTCFullYear(b.getUTCFullYear() - 1);
    start = iso(a); end = iso(b); typical = true; host = "archive-api.open-meteo.com/v1/archive";
  }
  const q = new URLSearchParams({
    latitude: lat, longitude: lon, start_date: start, end_date: end, timezone: "auto",
    daily: "temperature_2m_max,temperature_2m_min,precipitation_sum"
  });
  const r = await fetch(`https://${host}?${q}`, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) return null;
  const d = (await r.json()).daily;
  if (!d || !d.time || !d.time.length) return null;
  const avg = (a) => a.filter((x) => x != null).reduce((s, x, _, arr) => s + x / arr.length, 0);
  const rain = d.precipitation_sum.filter((x) => x != null);
  const first = (a) => avg(a.slice(0, 3));   // arrival day and the two after it
  return {
    typical,
    arrival: { min: Math.round(first(d.temperature_2m_min)), max: Math.round(first(d.temperature_2m_max)), date: from },
    max: Math.round(avg(d.temperature_2m_max)),
    min: Math.round(avg(d.temperature_2m_min)),
    rainyDays: rain.filter((x) => x >= 1).length,
    days: d.time.length
  };
}

async function activities(airport, lang) {
  if (!process.env.AMADEUS_API_KEY) return [];
  const base = process.env.AMADEUS_GATEWAY_URL || "https://api.amadeus.com";
  const attempt = async (loc) => {
    const q = new URLSearchParams({ ...loc, maxRecommendations: "4", currency: "EUR" });
    const r = await fetch(`${base}/recommendation/v1/top-activities?${q}`, {
      headers: { "X-API-Key": process.env.AMADEUS_API_KEY, Accept: "application/json", "Accept-Language": lang === "en" ? "en" : "it" },
      signal: AbortSignal.timeout(8000)
    });
    return r.ok ? r.json() : null;
  };
  let list = await attempt({ cityName: airport.city });
  if (!Array.isArray(list)) list = await attempt({ lat: String(airport.lat), lon: String(airport.lon) });
  if (!Array.isArray(list)) return [];
  return list.filter((p) => p.productId && p.title).slice(0, 4).map((p) => ({
    id: p.productId,
    title: p.title,
    price: p.minPrice != null ? Math.round(p.minPrice) : null,
    currency: p.priceCurrency || "EUR",
    rating: p.rating ? Number(p.rating.toFixed(1)) : null,
    link: p.bookingUrl || null
  }));
}

// City photo from Wikipedia (free, no key). Cached at the edge for a week.
async function photo(city, country) {
  return (await photoOf(city)) || (await photoOf(`${city}, ${country}`));
}
async function photoOf(city) {
  try {
    const r = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(city.replace(/ /g, "_"))}`,
      { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    const j = await r.json();
    if (j.type === "disambiguation" || !j.thumbnail) return null;
    const oh = (j.originalimage && j.originalimage.height) || 0;
    if (oh && j.originalimage.width && oh > j.originalimage.width * 1.05) return null; // portrait crops badly
    // Wikimedia only serves standard thumbnail widths, and never larger than the original.
    const ow = (j.originalimage && j.originalimage.width) || 0;
    const w = ow >= 960 ? 960 : ow >= 500 ? 500 : 0;
    return w ? j.thumbnail.source.replace(/\/\d+px-/, `/${w}px-`) : j.thumbnail.source;
  } catch { return null; }
}
const UA = "MidPointFlights/1.0 (https://midpoint-flights.vercel.app; contact via site)";

module.exports = async (req, res) => {
  const { code, from, to, only, lang } = req.query || {};
  const airport = code ? getAirport(String(code).toUpperCase()) : null;
  if (only === "img") {
    if (!airport) return res.status(404).end();
    try {
      const u = await photo(airport.city, airport.country);
      const r = u && await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(6000) });
      if (!r || !r.ok) return res.status(404).end();
      res.setHeader("Content-Type", r.headers.get("content-type") || "image/jpeg");
      res.setHeader("Cache-Control", "public, s-maxage=2592000, max-age=86400, stale-while-revalidate=86400");
      return res.status(200).end(Buffer.from(await r.arrayBuffer()));
    } catch { return res.status(404).end(); }
  }
  if (only === "photo") {
    if (!airport) return res.status(400).json({ error: "code" });
    res.setHeader("Cache-Control", "public, s-maxage=604800, stale-while-revalidate=2592000");
    return res.status(200).json({ photo: await photo(airport.city, airport.country) });
  }
  if (!airport || !DATE.test(from || "")) return res.status(400).json({ error: "Servono code e from." });
  const end = DATE.test(to || "") ? to : from;
  const [w, a] = await Promise.allSettled([
    only === "activities" ? null : weather(airport.lat, airport.lon, from, end),
    only === "weather" ? [] : activities(airport, lang)
  ]);
  res.setHeader("Cache-Control", "s-maxage=3600, stale-while-revalidate=86400");
  res.status(200).json({
    weather: w.status === "fulfilled" ? w.value : null,
    activities: a.status === "fulfilled" ? a.value : []
  });
};
