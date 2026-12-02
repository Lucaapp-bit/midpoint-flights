# MidPoint Flights

Trova la città "punto d'incontro" più economica per due viaggiatori.
Frontend statico (`index.html`) + funzioni serverless Vercel in `api/`.

## Dati voli
- Default: provider `mock` (prezzi deterministici basati sulla distanza).
- Amadeus Travel Builder (ha la precedenza se la chiave è presente): imposta su Vercel `AMADEUS_API_KEY`
  (variabile segreta; `AMADEUS_GATEWAY_URL` è opzionale, default `https://api.amadeus.com`). Offerte al momento
  della ricerca, nome della compagnia e link di prenotazione. Accesso: https://eu1.ironcladapp.com/public-launch/6aaa463f6f95614fe0f6db9d
  Con Amadeus c'è l'opzione "Voglio arrivare insieme" (casella e ore di differenza, default 2): per ogni città si confrontano le 6 offerte più economiche di ciascuno
  e si sceglie la coppia più economica che arriva a meno di 2 ore di distanza (`maxArrivalGapMinutes` in `/api/meeting-points`).
  Per usare un altro provider tenendo la chiave: `FLIGHT_PROVIDER=travelpayouts|duffel|mock`.
- Dati reali (consigliato): imposta su Vercel `TRAVELPAYOUTS_TOKEN` (gratuito, travelpayouts.com → Tools → Data API).
  Una chiamata per aeroporto di partenza restituisce i prezzi più bassi visti di recente verso tutto il mondo
  (dati in cache di Aviasales, non quotazioni live). Se manca il giorno esatto, allarga al mese.
- Alternativa: imposta su Vercel `FLIGHT_PROVIDER=duffel` e `DUFFEL_TOKEN=<token Duffel>`.
  Un token `duffel_test_...` restituisce offerte sintetiche (il sito lo segnala); servono un account
  Duffel attivato e un token `duffel_live_...` per tariffe vere.
- Destinazioni: ~280 città nel mondo (`api/_airports.js` + `api/_world.js`). Con un provider reale
  si interrogano solo le 12 città geograficamente più adatte (limite di tempo 24 s), con il mock tutte.

## Test locale
```
npx vercel dev
```
