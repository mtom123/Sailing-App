import { TIDE_PORTS } from './tideData.js'
import { haversine } from './geo.js'

/*
 * Livello dell'acqua: quanti cm sopra o sotto il livello medio del mare.
 * Da noi la marea è di 20–30 cm (un metro in alto Adriatico), ma la pressione
 * sposta l'acqua anche di più: circa 1 cm in meno per ogni hPa in più. A La
 * Spezia il 30/11/2026, con 1026 hPa: −17 cm alle 7, +8 alle 14.
 *
 * La marea si calcola qui dalle costanti armoniche del porto più vicino
 * (tideData.js, ricavate da un anno di livelli Open-Meteo Marine), quindi c'è
 * sempre, anche senza rete. Confronto col mareografo di La Spezia, 17/11–
 * 10/12/2026: marea + pressione errore tipico 6 cm, previsione 5,6 cm.
 */

const MAX_KM = 120 // oltre, il porto non dice più niente del punto
const REF_HPA = 1013.25
const rad = Math.PI / 180

// Numeri di Doodson: T (angolo solare), s, h, p, fase
const CONST = {
  M2: [2, -2, 2, 0, 0],
  S2: [2, 0, 0, 0, 0],
  N2: [2, -3, 2, 1, 0],
  K2: [2, 0, 2, 0, 0],
  K1: [1, 0, 1, 0, -90],
  O1: [1, -2, 1, 0, 90],
  P1: [1, 0, -1, 0, 90],
  Q1: [1, -3, 1, 1, 90],
}

// Correzioni del nodo lunare (ciclo di 18,6 anni): ampiezza e fase
function nodal(name, N) {
  const c = Math.cos(N * rad)
  const s = Math.sin(N * rad)
  if (name === 'M2' || name === 'N2') return [1 - 0.037 * c, -2.1 * s]
  if (name === 'K2') return [1.024 + 0.286 * c, -17.7 * s]
  if (name === 'K1') return [1.006 + 0.115 * c, -8.9 * s]
  if (name === 'O1' || name === 'Q1') return [1.009 + 0.187 * c, 10.8 * s]
  return [1, 0]
}

/** Marea astronomica in cm a un istante, per un porto di tideData. */
export function astroTide(port, ms) {
  const d = ms / 86400000 - 10957.5 // giorni da J2000
  const T = ((ms / 3600000) % 24) * 15
  const s = 218.3165 + 13.17639648 * d
  const h = 280.4661 + 0.98564736 * d
  const p = 83.3532 + 0.11140353 * d
  const N = 125.0445 - 0.05295377 * d
  let out = 0
  for (const [name, k] of Object.entries(CONST)) {
    const [amp, phase] = port.h[name]
    const [f, u] = nodal(name, N)
    out += amp * f * Math.cos((k[0] * T + k[1] * s + k[2] * h + k[3] * p + k[4] + u - phase) * rad)
  }
  return out
}

/** Il porto di riferimento per un punto: { ...porto, km } o null se è lontano. */
export function nearestPort(lat, lon) {
  let best = null
  for (const p of TIDE_PORTS) {
    const km = haversine(lat, lon, p.lat, p.lon) / 1000
    if (!best || km < best.km) best = { ...p, km }
  }
  return best && best.km <= MAX_KM ? best : null
}

// Valore di una serie [{ t, v }] a un istante, interpolato; null nei buchi e fuori
function valueAt(series, ms) {
  if (!series?.length || ms < series[0].t || ms > series[series.length - 1].t) return null
  let lo = 0
  let hi = series.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (series[mid].t <= ms) lo = mid
    else hi = mid
  }
  const a = series[lo]
  const b = series[hi]
  if (b.t === a.t) return a.v
  if (b.t - a.t > 3 * 3600000) return null
  return a.v + ((b.v - a.v) * (ms - a.t)) / (b.t - a.t)
}

/**
 * Livello tra t0 e t1 ogni 10 minuti: { points: [{ t, v (cm) }], kind }.
 * kind: 'forecast' (previsione del livello, con vento e pressione),
 * 'pressure' (marea + pressione) o 'astro' (solo marea). Uno solo per tutta
 * la finestra: mescolarli farebbe gradini che non esistono.
 * levels: [{ t, v }] cm sul medio; pressures: [{ t, v }] hPa.
 */
export function waterLevel(port, t0, t1, { levels, pressures } = {}) {
  const STEP = 600000
  const covers = (s) => s?.length > 1 && s[0].t <= t0 + 3600000 && s[s.length - 1].t >= t1 - 6 * 3600000
  const kind = covers(levels) ? 'forecast' : covers(pressures) ? 'pressure' : 'astro'
  const points = []
  for (let t = Math.ceil(t0 / STEP) * STEP; t <= t1; t += STEP) {
    let v
    if (kind === 'forecast') v = valueAt(levels, t)
    else if (kind === 'pressure') {
      const p = valueAt(pressures, t)
      v = p == null ? null : astroTide(port, t) - (p - REF_HPA)
    } else v = astroTide(port, t)
    if (v != null) points.push({ t, v })
  }
  return { points, kind }
}

/** Alte e basse: [{ t, v, high }], saltando i gradini sotto `minCm`. */
export function tideExtremes(points, minCm = 2) {
  const out = []
  let hi = points[0]
  let lo = points[0]
  let dir = 0
  for (const p of points) {
    if (p.v > hi.v) hi = p
    if (p.v < lo.v) lo = p
    if (dir >= 0 && hi.v - p.v >= minCm) {
      if (hi !== points[0]) out.push({ ...hi, high: true })
      dir = -1
      lo = p
      hi = p
    } else if (dir <= 0 && p.v - lo.v >= minCm) {
      if (lo !== points[0]) out.push({ ...lo, high: false })
      dir = 1
      hi = p
      lo = p
    }
  }
  return out
}

/** Pressione per waterLevel: quella dove guarda la carta; se manca, del barografo. */
export function tidePressures(hourly, baro) {
  const here = (hourly || []).filter((h) => h.pressure != null).map((h) => ({ t: new Date(h.t).getTime(), v: h.pressure }))
  return here.length > 1 ? here : (baro?.model || []).map((x) => ({ t: x.t, v: x.p }))
}

/** "+8", "−17", "0" */
export const cmText = (v) => {
  const r = Math.round(v)
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}`
}

/** ferma, in salita o in discesa, dalla variazione in mezz'ora */
export const tideTrend = (deltaCm) => (Math.abs(deltaCm) < 0.5 ? 'ferma' : deltaCm > 0 ? 'in salita' : 'in discesa')

/**
 * La marea a un istante: { v (cm), trend, high, low (prossime, { t, v } o
 * undefined), kind } o null.
 */
export function tideAt(port, at, sources = {}) {
  const H = 3600000
  // Col cursore in fondo alle previsioni la finestra si accorcia, non si cambia metodo
  const ends = [sources.levels, sources.pressures].map((x) => x?.[x.length - 1]?.t).filter((t) => t > at + H)
  const { points, kind } = waterLevel(port, at - 8 * H, Math.min(at + 16 * H, ...ends.slice(0, 1)), sources)
  if (points.length < 2) return null
  const near = (ms) => points.reduce((a, b) => (Math.abs(b.t - ms) < Math.abs(a.t - ms) ? b : a))
  const now = near(at)
  if (Math.abs(now.t - at) > H) return null
  const next = tideExtremes(points).filter((e) => e.t > at)
  return { v: now.v, trend: tideTrend(near(at + H / 2).v - now.v), high: next.find((e) => e.high), low: next.find((e) => !e.high), kind }
}
