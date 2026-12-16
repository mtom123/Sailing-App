import { SEA_LAYERS } from './seaLayers.js'

/*
 * Temperatura del mare in un punto dall'analisi satellitare giornaliera di
 * Copernicus Marine (la stessa dello strato Temperatura mare): maglie di
 * ~1 km, ultimo giorno disponibile, di solito ieri. Non passa da Open-Meteo,
 * che dalla rete del telefono può rifiutare le richieste (il limite orario è
 * per indirizzo, e quello del telefono è condiviso con altri).
 */

const WMTS = 'https://wmts.marine.copernicus.eu/teroWmts'
const Z = 10 // pixel da ~110 m: più fitto delle maglie del dato
const TIMEOUT_MS = 8000
const KEEP_MS = 3 * 3600000
const MAX_KEPT = 200
const DAYS_BACK = 4
const NEAR_KM = 2
const rad = Math.PI / 180
const kept = new Map() // "lat,lon" (0,01°) → { at, value }
let lastDay = null // giorno che ha risposto, per non riprovare gli altri

const dayAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

// Valore in un punto per un giorno: gradi, null se lì non c'è mare, undefined se il giorno non c'è
async function ask(lat, lon, day, signal) {
  const n = 2 ** Z
  const fx = ((lon + 180) / 360) * n
  const fy = ((1 - Math.log(Math.tan(lat * rad) + 1 / Math.cos(lat * rad)) / Math.PI) / 2) * n
  const q = new URLSearchParams({
    SERVICE: 'WMTS',
    VERSION: '1.0.0',
    REQUEST: 'GetFeatureInfo',
    LAYER: SEA_LAYERS.seaTemp.layer,
    STYLE: SEA_LAYERS.seaTemp.cmap,
    TILEMATRIXSET: 'EPSG:3857',
    FORMAT: 'image/png',
    INFOFORMAT: 'application/json',
    TIME: `${day}T00:00:00.000Z`,
    TILEMATRIX: Z,
    TILEROW: Math.floor(fy),
    TILECOL: Math.floor(fx),
    I: Math.floor((fx % 1) * 256),
    J: Math.floor((fy % 1) * 256),
  })
  const r = await fetch(`${WMTS}?${q}`, { signal })
  if (r.status === 400) return undefined // giorno non ancora pubblicato
  if (!r.ok) throw new Error(`Copernicus HTTP ${r.status}`)
  const k = (await r.json())?.features?.[0]?.properties?.value
  return Number.isFinite(k) ? k - 273.15 : null
}

async function read(lat, lon, signal) {
  const days = [...new Set([lastDay, ...Array.from({ length: DAYS_BACK }, (_, i) => dayAgo(i + 1))].filter(Boolean))].sort().reverse()
  for (const day of days) {
    const c = await ask(lat, lon, day, signal)
    if (c === undefined) continue
    lastDay = day
    if (c != null) return { c, day, near: false }
    // Sotto costa la maglia è "terra": il mare più vicino nelle otto direzioni
    const ring = await Promise.all(
      [0, 45, 90, 135, 180, 225, 270, 315].map((a) =>
        ask(lat + (NEAR_KM / 111.2) * Math.cos(a * rad), lon + ((NEAR_KM / 111.2) * Math.sin(a * rad)) / Math.cos(lat * rad), day, signal).catch(() => null)
      )
    )
    const sea = ring.filter(Number.isFinite)
    return sea.length ? { c: sea.reduce((s, v) => s + v, 0) / sea.length, day, near: true } : { c: null, day, near: false }
  }
  return { c: null, day: null, near: false }
}

/**
 * { c (gradi, null se lì non c'è dato), day: 'AAAA-MM-GG', near: preso dal
 * mare entro 2 km }, o null se il servizio non ha risposto.
 */
export async function seaTempSat(lat, lon) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`
  const hit = kept.get(key)
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.value
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const value = await read(lat, lon, ctrl.signal)
    kept.set(key, { at: Date.now(), value })
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value)
    return value
  } catch {
    return hit?.value ?? null
  } finally {
    clearTimeout(timer)
  }
}
