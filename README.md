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

## Date flessibili
"Non hai date precise? cerca la data più economica": si sceglie quanti mesi guardare (1-3), il giorno di partenza
(giovedì, venerdì o sabato) e la durata (2, 3, 4 o 7 notti). Il sito lancia una ricerca per ogni data (massimo 10, due alla volta)
con `maxCandidates=4` città ciascuna, mostra i risultati man mano e, toccando una data, apre la ricerca completa.
Con Amadeus servono circa 8 chiamate per data, quindi fino a ~80 per una ricerca: tienilo presente per i limiti della chiave.

## Low cost e Turkish Airlines (Ignav)

Con `IGNAV_API_KEY` impostata (solo lato server, mai nel codice) la ricerca affianca ad Amadeus i prezzi di Ignav:
Ryanair, easyJet, Wizz Air, Pegasus, AJet, Turkish Airlines. Per ogni città si tiene l'offerta più economica tra le due fonti.
Ignav conta le richieste (1.000 gratis, poi a pagamento): una ricerca ne usa alcune decine. Il link di prenotazione
si chiede solo per le città mostrate.
