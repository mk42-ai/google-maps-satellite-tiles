# google-maps-satellite-tiles

Serverless proxy for Google Map Tiles API — 2D Satellite Tiles (Essentials SKU, 10k free/month).

## Flow

Google's 2D tile API needs a session token created once (valid ~2 weeks), then reused for every tile fetch. This proxy caches sessions in-memory keyed by request options.

## Endpoints

- `POST /session` — create (or fetch cached) session.  
  Body: `{ mapType?: "satellite"|"roadmap"|"terrain", language?: "en-US", region?: "US", scale?, highDpi?, layerTypes?, overlay?, imageFormat? }`
- `GET /tile?z=&x=&y=&mapType=satellite&...` — returns `{ z, x, y, contentType, sizeBytes, base64, session, sessionExpiry }`. Handles session automatically.
- `GET /tile-image?z=&x=&y=` — returns raw PNG/JPEG bytes for direct `<img src=>` embedding.
- `GET /health` — liveness probe.

## Env

- `GOOGLE_MAPS_API_KEY` — Google Cloud API key with **Map Tiles API** enabled.

## Deploy

Registered on on-demand.io at `https://serverless.on-demand.io/apps/google-maps-satellite-tiles`.
