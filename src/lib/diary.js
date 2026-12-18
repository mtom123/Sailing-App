import { ANCHORAGES } from '../data/anchorages.js'
import { cardinal, haversine } from './geo.js'
import { meteoBlocked, noteMeteoStatus } from './meteoLimit.js'
import { sampleWind } from '../routing/isochroneEngine.js'

/*
 * Diario di bordo: ogni traccia salvata è una navigazione, con in più
 * `diary` nella stessa scheda dell'archivio (trackStore), così copia di
 * sicurezza e carta la trovano già:
 * { from, to, log, logDone, oreInizio, oreFine, crew, notes }
 * from, to: undefined = da cercare, '' = non trovato.
 * log: vento, onda, corrente e pressione nel punto dove si era, ogni mezz'ora
 * (ogni ora nelle navigazioni lunghe): { t, lat, lon, src, wind, gust, dir,
 * wave, waveDir, wavePer, cur, curDir, hPa }. src 'bordo' = vento misurato
 * dalla centralina, 'prev' = previsione. Si raccoglie mentre si naviga
 * (track.wxLog), dai dati che l'app ha già; quello che manca, e le tracce di
 * prima, si chiede dopo a Open-Meteo. logDone: non c'è altro da chiedere.
 */

const NEAR_MARK_M = 400
const NEAR_ANCHORAGE_M = 1200
const WX_MAX_AGE_MS = 85 * 86400000 // Open-Meteo tiene circa tre mesi
const TIMEOUT_MS = 12000

const getJson = async (url) => {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const r = await fetch(url, { signal: ctrl.signal })
    if (url.includes('open-meteo')) noteMeteoStatus(r.status)
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return await r.json()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Nome del posto: un marker proprio lì vicino, una rada conosciuta, o il
 * paese da OpenStreetMap. '' in mare aperto. Lancia se manca la rete.
 */
export async function placeName(lat, lon, marks = []) {
  const nearest = (list, maxM) => {
    let best = null
    for (const p of list) {
      const m = p.name ? haversine(lat, lon, p.lat, p.lon) : Infinity
      if (m <= maxM && (!best || m < best.m)) best = { name: p.name, m }
    }
    return best?.name
  }
  const known = nearest(marks, NEAR_MARK_M) || nearest(ANCHORAGES, NEAR_ANCHORAGE_M)
  if (known) return known
  const q = new URLSearchParams({ lat: lat.toFixed(4), lon: lon.toFixed(4), format: 'jsonv2', zoom: '13', 'accept-language': 'it' })
  const d = await getJson(`https://nominatim.openstreetmap.org/reverse?${q}`)
  const a = d?.address
  return a ? a.city || a.town || a.village || a.municipality || d.name || '' : ''
}

// ---------------------------------------------------- meteo lungo la rotta

export const LOG_EVERY_MS = 30 * 60000
const MAX_LOG = 24
const GRID_MAX_KM = 30
const KMH_TO_KN = 0.539956
const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null)
const r0 = (v) => (Number.isFinite(v) ? Math.round(v) : null)
const deg = (v) => (Number.isFinite(v) ? Math.round(((v % 360) + 360) % 360) : null)

/**
 * Le condizioni adesso in un punto, dai dati già scaricati (la griglia della
 * carta) e dalla centralina. null se la griglia è di un'altra zona.
 */
export function liveSample(lat, lon, t, { grib, boatWind, pressure } = {}) {
  const at = (p) => {
    let best = 0
    for (let i = 1; i < p.times.length; i++) if (Math.abs(Date.parse(p.times[i]) - t) < Math.abs(Date.parse(p.times[best]) - t)) best = i
    return Math.abs(Date.parse(p.times[best]) - t) <= 5400000 ? best : -1
  }
  // Il punto di griglia più vicino che ha quel dato (sotto costa il mare manca)
  const near = (key) => {
    let best = null
    for (const p of grib?.grid || []) {
      if (!p.times?.length || !p[key]) continue
      const km = haversine(lat, lon, p.lat, p.lon) / 1000
      if (km > GRID_MAX_KM || (best && km >= best.km)) continue
      const i = at(p)
      if (i >= 0 && p[key][i] != null) best = { p, i, km }
    }
    return best
  }
  const w = near('wind')
  const measured = boatWind?.twd != null && Number.isFinite(boatWind.tws)
  if (!w && !measured) return null
  const fw = w ? sampleWind(grib, lat, lon, t) : null
  const sea = near('wave')
  const cur = near('currSpeed')
  return {
    t,
    lat: Math.round(lat * 1e4) / 1e4,
    lon: Math.round(lon * 1e4) / 1e4,
    src: measured ? 'bordo' : 'prev',
    wind: r0(measured ? boatWind.tws : fw.speed),
    gust: w ? r0(w.p.gust?.[w.i]) : null,
    dir: deg(measured ? boatWind.twd : fw.dir),
    wave: sea ? r1(sea.p.wave[sea.i]) : null,
    waveDir: sea ? deg(sea.p.waveDir?.[sea.i]) : null,
    wavePer: sea ? r0(sea.p.wavePeriod?.[sea.i]) : null,
    cur: cur ? r1(cur.p.currSpeed[cur.i]) : null,
    curDir: cur ? deg(cur.p.currDir?.[cur.i]) : null,
    hPa: r0(pressure),
  }
}

// Ore e posizioni del registro: ogni mezz'ora, più rade se è lunga, e l'arrivo
function logTargets(segments) {
  const pts = segments.flat()
  if (!pts.length) return []
  const t0 = pts[0][2]
  const t1 = pts[pts.length - 1][2]
  const step = Math.max(LOG_EVERY_MS, Math.ceil((t1 - t0) / (MAX_LOG - 1) / 3600000 - 0.5) * 3600000)
  const times = []
  for (let t = t0; t < t1 - step / 3; t += step) times.push(t)
  times.push(t1)
  let i = 0
  return times.map((t) => {
    while (i < pts.length - 1 && Math.abs(pts[i + 1][2] - t) <= Math.abs(pts[i][2] - t)) i++
    return { t, lat: pts[i][0], lon: pts[i][1] }
  })
}

async function fetchLog(targets) {
  if (meteoBlocked()) throw new Error('limite orario')
  const day = (ms) => new Date(ms).toISOString().slice(0, 10)
  const base = {
    latitude: targets.map((p) => p.lat.toFixed(3)).join(','),
    longitude: targets.map((p) => p.lon.toFixed(3)).join(','),
    start_date: day(targets[0].t - 1800000),
    end_date: day(targets[targets.length - 1].t + 1800000),
    timeformat: 'unixtime',
  }
  const [air, sea] = await Promise.all([
    getJson(`https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ ...base, hourly: 'wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl', wind_speed_unit: 'kn' })}`),
    getJson(`https://marine-api.open-meteo.com/v1/marine?${new URLSearchParams({ ...base, hourly: 'wave_height,wave_direction,wave_period,ocean_current_velocity,ocean_current_direction' })}`),
  ])
  const list = (x) => (Array.isArray(x) ? x : [x])
  return targets.map((p, k) => {
    const a = list(air)[k]?.hourly
    const m = list(sea)[k]?.hourly
    const at = (h, key) => {
      const i = h?.time ? h.time.findIndex((s) => Math.abs(s * 1000 - p.t) <= 1800000) : -1
      return i >= 0 ? h[key]?.[i] : null
    }
    return {
      t: p.t,
      lat: Math.round(p.lat * 1e4) / 1e4,
      lon: Math.round(p.lon * 1e4) / 1e4,
      src: 'prev',
      wind: r0(at(a, 'wind_speed_10m') ?? NaN),
      gust: r0(at(a, 'wind_gusts_10m') ?? NaN),
      dir: deg(at(a, 'wind_direction_10m') ?? NaN),
      wave: r1(at(m, 'wave_height') ?? NaN),
      waveDir: deg(at(m, 'wave_direction') ?? NaN),
      wavePer: r0(at(m, 'wave_period') ?? NaN),
      cur: r1((at(m, 'ocean_current_velocity') ?? NaN) * KMH_TO_KN),
      curDir: deg(at(m, 'ocean_current_direction') ?? NaN),
      hPa: r0(at(a, 'pressure_msl') ?? NaN),
    }
  })
}

/** Il registro intero: { log, done }. Vale quello raccolto a bordo, il resto si chiede. */
async function weatherLog(track) {
  const live = track.wxLog || []
  const targets = logTargets(track.segments)
  const own = (p) => live.find((s) => Math.abs(s.t - p.t) <= LOG_EVERY_MS / 2 && s.wind != null && s.wave != null)
  const holes = targets.filter((p) => !own(p))
  if (!holes.length) return { log: targets.map(own), done: true }
  if (Date.now() - track.start > WX_MAX_AGE_MS) return { log: live, done: true }
  try {
    const got = new Map((await fetchLog(holes)).map((s) => [s.t, s]))
    // Il vento misurato a bordo resta anche dove mancava il mare
    const log = targets.map((p) => {
      const s = own(p)
      if (s) return s
      const f = got.get(p.t)
      const b = live.find((x) => x.src === 'bordo' && Math.abs(x.t - p.t) <= LOG_EVERY_MS / 2)
      return b ? { ...f, src: 'bordo', wind: b.wind, dir: b.dir } : f
    })
    return { log: log.filter((s) => s.wind != null || s.wave != null), done: true }
  } catch {
    return { log: live, done: false }
  }
}

/** Riassunto del registro: { windMin, windMax, gust, dir0, dir1, wave, cur, p0, p1 } o null */
export function logSummary(log) {
  const vals = (k) => (log || []).map((s) => s[k]).filter(Number.isFinite)
  const wind = vals('wind')
  if (!wind.length) return null
  const max = (k) => (vals(k).length ? Math.max(...vals(k)) : null)
  const p = vals('hPa')
  const d = vals('dir')
  return { windMin: Math.min(...wind), windMax: Math.max(...wind), gust: max('gust'), dir0: d[0] ?? null, dir1: d[d.length - 1] ?? null, wave: max('wave'), cur: max('cur'), p0: p[0] ?? null, p1: p[p.length - 1] ?? null }
}

/** "8–14 kn da SO a O, raffiche 19 · onda 0,6 m · corrente 0,4 kn · 1018 → 1015 hPa" (i massimi) */
export function weatherText(log) {
  const wx = logSummary(log)
  if (!wx) return ''
  const out = []
  const kn = wx.windMin === wx.windMax ? `${wx.windMax}` : `${wx.windMin}–${wx.windMax}`
  const a = wx.dir0 != null ? cardinal(wx.dir0) : ''
  const b = wx.dir1 != null ? cardinal(wx.dir1) : ''
  out.push(`${kn} kn${a ? ` da ${a}${b && b !== a ? ` a ${b}` : ''}` : ''}${wx.gust > wx.windMax + 2 ? `, raffiche ${wx.gust}` : ''}`)
  if (wx.wave != null) out.push(`onda ${String(wx.wave).replace('.', ',')} m`)
  if (wx.cur >= 0.1) out.push(`corrente ${String(wx.cur).replace('.', ',')} kn`)
  if (wx.p0 != null) out.push(wx.p0 === wx.p1 ? `${wx.p0} hPa` : `${wx.p0} → ${wx.p1} hPa`)
  return out.join(' · ')
}

/** "Sestri Levante → Portofino", o il nome della traccia finché non si sa */
export function tripTitle(t) {
  const { from, to } = t.diary || {}
  if (from && to) return from === to ? `${from}, uscita` : `${from} → ${to}`
  return from ? `Da ${from}` : to ? `Verso ${to}` : t.name
}

const firstLast = (segments) => {
  const pts = segments.flat()
  return pts.length ? [pts[0], pts[pts.length - 1]] : null
}

/**
 * Quello che manca a una navigazione (posti e meteo): { patch, complete }.
 * complete false se la rete non ha risposto: si riprova un'altra volta.
 */
export async function missingDiary(track, marks) {
  const ends = firstLast(track.segments)
  if (!ends) return { patch: {}, complete: true }
  const [a, b] = ends
  const d = track.diary || {}
  const patch = {}
  let complete = true
  const tryPut = async (key, fn) => {
    if (d[key] !== undefined) return
    try {
      patch[key] = await fn()
    } catch {
      complete = false
    }
  }
  await tryPut('from', () => placeName(a[0], a[1], marks))
  await tryPut('to', async () => {
    if (haversine(a[0], a[1], b[0], b[1]) < 500 && (patch.from ?? d.from) !== undefined) return patch.from ?? d.from
    await new Promise((r) => setTimeout(r, 1100)) // Nominatim: una richiesta al secondo
    return placeName(b[0], b[1], marks)
  })
  if (!d.logDone) {
    const { log, done } = await weatherLog(track)
    patch.log = log
    patch.logDone = done
    complete = complete && done
  }
  return { patch, complete }
}
