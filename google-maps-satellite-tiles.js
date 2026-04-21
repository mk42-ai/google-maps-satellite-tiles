const express = require('express');
const app = express();
app.use(express.json());

const TILE_BASE = 'https://tile.googleapis.com/v1';
const PROXY_BASE = 'https://serverless.on-demand.io/apps/google-maps-satellite-tiles';

// In-memory session cache. Sessions are valid ~2 weeks per Google.
// Cache persists for the lifetime of the container.
const sessionCache = new Map(); // key: cacheKey -> { session, expiry, imageFormat, tileWidth, tileHeight }

function cacheKey({ mapType, language, region, scale, highDpi, layerTypes, overlay }) {
  return JSON.stringify({
    mapType: mapType || 'satellite',
    language: language || 'en-US',
    region: region || 'US',
    scale: scale || 'scaleFactor1x',
    highDpi: !!highDpi,
    layerTypes: layerTypes || [],
    overlay: !!overlay
  });
}

async function createSession(opts) {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) throw new Error('GOOGLE_MAPS_API_KEY not configured');

  const body = {
    mapType: opts.mapType || 'satellite',
    language: opts.language || 'en-US',
    region: opts.region || 'US'
  };
  if (opts.scale) body.scale = opts.scale;
  if (opts.highDpi !== undefined) body.highDpi = !!opts.highDpi;
  if (Array.isArray(opts.layerTypes) && opts.layerTypes.length) body.layerTypes = opts.layerTypes;
  if (opts.overlay !== undefined) body.overlay = !!opts.overlay;
  if (opts.imageFormat) body.imageFormat = opts.imageFormat;

  const url = `${TILE_BASE}/createSession?key=${apiKey}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  if (!response.ok) {
    const err = new Error(`createSession upstream ${response.status}`);
    err.status = response.status;
    err.body = text;
    throw err;
  }
  return JSON.parse(text);
}

async function getOrCreateSession(opts) {
  const key = cacheKey(opts);
  const now = Math.floor(Date.now() / 1000);
  const cached = sessionCache.get(key);
  if (cached && Number(cached.expiry) > now + 60) return cached;

  const fresh = await createSession(opts);
  sessionCache.set(key, fresh);
  return fresh;
}

// POST /session — explicitly create/fetch a Google Map Tiles session.
// Body: { mapType?, language?, region?, scale?, highDpi?, layerTypes?, overlay?, imageFormat? }
// Returns the session object.
app.post('/session', async (req, res) => {
  try {
    const sess = await getOrCreateSession(req.body || {});
    res.json({
      proxy: PROXY_BASE,
      session: sess.session,
      expiry: sess.expiry,
      tileWidth: sess.tileWidth,
      tileHeight: sess.tileHeight,
      imageFormat: sess.imageFormat,
      note: 'Sessions remain valid for approximately 2 weeks. This proxy caches sessions in-memory keyed by request options.'
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, details: (err.body || '').slice(0, 1000) });
  }
});

// GET /tile?z=&x=&y=&mapType=satellite&language=en-US&region=US
// Returns the tile PNG/JPEG as base64 plus a signed tile URL for direct browser use.
app.get('/tile', async (req, res) => {
  try {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) return res.status(500).json({ error: 'GOOGLE_MAPS_API_KEY not configured' });

    const z = req.query.z, x = req.query.x, y = req.query.y;
    if (z === undefined || x === undefined || y === undefined) {
      return res.status(400).json({ error: 'Query params z, x, y are required' });
    }
    const zn = Number(z), xn = Number(x), yn = Number(y);
    if (!Number.isInteger(zn) || !Number.isInteger(xn) || !Number.isInteger(yn)) {
      return res.status(400).json({ error: 'z, x, y must be integers' });
    }

    const sess = await getOrCreateSession({
      mapType: req.query.mapType || 'satellite',
      language: req.query.language || 'en-US',
      region: req.query.region || 'US',
      scale: req.query.scale,
      highDpi: req.query.highDpi === 'true' || req.query.highDpi === '1',
      layerTypes: req.query.layerTypes ? String(req.query.layerTypes).split(',') : undefined,
      overlay: req.query.overlay === 'true' || req.query.overlay === '1',
      imageFormat: req.query.imageFormat
    });

    const tileUrl = `${TILE_BASE}/2dtiles/${zn}/${xn}/${yn}?session=${encodeURIComponent(sess.session)}&key=${apiKey}`;
    const response = await fetch(tileUrl);
    if (!response.ok) {
      const body = await response.text();
      return res.status(response.status).json({
        error: `tile upstream ${response.status}`,
        details: body.slice(0, 1000)
      });
    }
    const contentType = response.headers.get('content-type') || sess.imageFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
    const buf = Buffer.from(await response.arrayBuffer());
    res.json({
      z: zn, x: xn, y: yn,
      contentType,
      sizeBytes: buf.length,
      base64: buf.toString('base64'),
      session: sess.session,
      sessionExpiry: sess.expiry,
      proxy: PROXY_BASE
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, details: (err.body || '').slice(0, 1000) });
  }
});

// GET /tile-image?z=&x=&y=...
// Same as /tile but returns the raw image bytes (for direct <img src=> embedding).
app.get('/tile-image', async (req, res) => {
  try {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) return res.status(500).json({ error: 'GOOGLE_MAPS_API_KEY not configured' });
    const { z, x, y } = req.query;
    if (z === undefined || x === undefined || y === undefined) {
      return res.status(400).json({ error: 'Query params z, x, y are required' });
    }
    const sess = await getOrCreateSession({
      mapType: req.query.mapType || 'satellite',
      language: req.query.language || 'en-US',
      region: req.query.region || 'US'
    });
    const tileUrl = `${TILE_BASE}/2dtiles/${Number(z)}/${Number(x)}/${Number(y)}?session=${encodeURIComponent(sess.session)}&key=${apiKey}`;
    const response = await fetch(tileUrl);
    if (!response.ok) {
      return res.status(response.status).json({ error: `tile upstream ${response.status}` });
    }
    const contentType = response.headers.get('content-type') || 'image/png';
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    res.set('Access-Control-Allow-Origin', '*');
    const buf = Buffer.from(await response.arrayBuffer());
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /health
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'google-maps-satellite-tiles' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Google Maps Satellite Tiles proxy on port ${PORT}`);
});
