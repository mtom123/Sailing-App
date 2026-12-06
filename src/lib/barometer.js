/*
 * Barografo: pressione al livello del mare nelle ultime 24 ore e nelle prossime
 * 48 (modello Open-Meteo), più le letture del barometro di bordo se arrivano da
 * Signal K. La regola del marinaio è il calo in 3 ore (scala WMO / Met Office):
 * da 3,5 hPa "in calo rapido", vento forte in arrivo; da 6 hPa "molto rapido",
 * fortunale possibile. Una depressione che scava piano conta lo stesso: 10 hPa
 * in 12 ore valgono come calo rapido.
 */

export const RAPID_3H = 3.5
export const STORM_3H = 6
export const RAPID_12H = 10
const FALLING_3H = 1.5
const FORECAST_H = 12 // l'allarme guarda avanti al massimo 12 ore

const H = 3600000

/** Pressione a un istante, interpolata tra le ore vicine; null fuori serie. */
export function pressureAt(series, ms) {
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
  if (b.t === a.t) return a.p
  // Letture di bordo con un buco (app chiusa): non si inventa la curva
  if (b.t - a.t > 2 * H) return null
  return a.p + ((b.p - a.p) * (ms - a.t)) / (b.t - a.t)
}

/** Calo (positivo se scende) nelle `hours` ore che finiscono a `endMs`. */
export function dropOver(series, endMs, hours) {
  const now = pressureAt(series, endMs)
  const before = pressureAt(series, endMs - hours * H)
  return now == null || before == null ? null : before - now
}

export function levelOf(drop3h, drop12h) {
  if (drop3h != null && drop3h >= STORM_3H) return 'storm'
  if ((drop3h != null && drop3h >= RAPID_3H) || (drop12h != null && drop12h >= RAPID_12H)) return 'rapid'
  if (drop3h != null && drop3h >= FALLING_3H) return 'falling'
  return 'ok'
}

const RANK = { ok: 0, falling: 1, rapid: 2, storm: 3 }
export const worse = (a, b) => (RANK[a] >= RANK[b] ? a : b)
export const alarming = (level) => RANK[level] >= RANK.rapid

/**
 * Lo stato del barometro adesso e nelle prossime ore.
 * measured: letture di bordo [{t, p}] (contano se coprono le ultime 3 ore).
 */
export function assessBarometer(model, measured, nowMs = Date.now()) {
  const boatOk = measured?.length > 1 && measured[0].t <= nowMs - 2.75 * H && measured[measured.length - 1].t >= nowMs - 0.5 * H
  const src = boatOk ? measured : model
  const lastT = src?.length ? Math.min(nowMs, src[src.length - 1].t) : nowMs
  const drop3h = dropOver(src, lastT, 3)
  const drop12h = dropOver(src, lastT, 12)
  const now = {
    value: pressureAt(src, lastT),
    drop3h,
    drop12h,
    level: levelOf(drop3h, drop12h),
    source: boatOk ? 'bordo' : 'modello',
  }

  // Avanti: la finestra di 3 ore che scende di più nelle prossime 12
  let forecast = null
  if (model?.length) {
    for (let t = nowMs + H; t <= nowMs + FORECAST_H * H; t += H) {
      const d3 = dropOver(model, t, 3)
      const d12 = dropOver(model, t, 12)
      const level = levelOf(d3, d12)
      if (alarming(level) && (!forecast || RANK[level] > RANK[forecast.level] || (level === forecast.level && d3 > forecast.drop3h))) {
        forecast = { level, drop3h: d3, drop12h: d12, atMs: t }
      }
    }
  }
  return { now, forecast, level: worse(now.level, forecast?.level || 'ok') }
}

const fmt = (v) => Math.abs(v).toFixed(1).replace('.', ',')

export function levelTitle(level) {
  return level === 'storm' ? 'CALO MOLTO RAPIDO · RISCHIO FORTUNALE' : level === 'rapid' ? 'PRESSIONE IN CALO RAPIDO' : ''
}

/** Una riga che dice perché: calo misurato o previsto, di quanto, quando. */
export function baroReason(a) {
  if (!a) return ''
  const hhmm = (ms) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  if (alarming(a.now.level)) {
    const d = a.now.drop3h != null && a.now.drop3h >= RAPID_3H ? `${fmt(a.now.drop3h)} hPa in 3 ore` : `${fmt(a.now.drop12h)} hPa in 12 ore`
    return `−${d} (${a.now.source === 'bordo' ? 'barometro di bordo' : 'modello'})`
  }
  if (a.forecast) {
    const d = a.forecast.drop3h >= RAPID_3H ? `${fmt(a.forecast.drop3h)} hPa in 3 ore` : `${fmt(a.forecast.drop12h)} hPa in 12 ore`
    return `Previsto −${d} entro le ${hhmm(a.forecast.atMs)}`
  }
  return ''
}
