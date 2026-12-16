import { haversine } from './geo.js'
import { meteoBlocked, noteMeteoStatus } from './meteoLimit.js'

/*
 * Temperatura del mare in superficie (modello, Open-Meteo Marine) in un punto.
 * Cambia piano e le maglie sono di vari km: la serie oraria scaricata vale
 * un'ora per tutti i punti della stessa casella di 0,05° (~5 km), così i
 * tocchi vicini non chiedono altro (il limite orario è per indirizzo).
 */

const CELL_DEG = 0.05
const KEEP_MS = 60 * 60 * 1000
const MAX_CELLS = 40
const TIMEOUT_MS = 10000
const cells = new Map() // casella → { at, lat, lon, hours: [{ t, c }] }

async function cellSeries(lat, lon) {
  const la = Math.round(lat / CELL_DEG) * CELL_DEG
  const lo = Math.round(lon / CELL_DEG) * CELL_DEG
  const key = `${la.toFixed(2)},${lo.toFixed(2)}`
  const hit = cells.get(key)
  if (hit && Date.now() - hit.at < KEEP_MS) return hit
  if (meteoBlocked()) return hit || null
  const p = new URLSearchParams({
    latitude: la.toFixed(2),
    longitude: lo.toFixed(2),
    hourly: 'sea_surface_temperature',
    past_days: '1',
    forecast_days: '4',
    timeformat: 'unixtime',
  })
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const r = await fetch(`https://marine-api.open-meteo.com/v1/marine?${p}`, { signal: ctrl.signal })
    noteMeteoStatus(r.status)
    if (!r.ok) return hit || null
    const d = await r.json()
    const hours = (d?.hourly?.time || [])
      .map((s, i) => ({ t: s * 1000, c: d.hourly.sea_surface_temperature?.[i] }))
      .filter((h) => Number.isFinite(h.c))
    const cell = { at: Date.now(), lat: d.latitude, lon: d.longitude, hours }
    cells.set(key, cell)
    if (cells.size > MAX_CELLS) cells.delete(cells.keys().next().value)
    return cell
  } catch {
    return hit || null // senza rete: l'ultima, se c'è
  } finally {
    clearTimeout(timer)
  }
}

/**
 * La serie per il punto: { hours, km } (km: distanza dalla maglia del
 * modello), hours vuoto a terra; null se non si è potuta scaricare.
 */
export async function seaTempSeries(lat, lon) {
  const cell = await cellSeries(lat, lon)
  return cell && { hours: cell.hours, km: haversine(lat, lon, cell.lat, cell.lon) / 1000 }
}

/** Gradi all'ora più vicina a `ms`; null se la serie non arriva lì. */
export function seaTempAt(series, ms) {
  let best = null
  for (const h of series?.hours || []) if (!best || Math.abs(h.t - ms) < Math.abs(best.t - ms)) best = h
  return best && Math.abs(best.t - ms) <= 2 * 3600000 ? best.c : null
}
