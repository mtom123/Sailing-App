/*
 * Asse del tempo comune ai grafici del pannello strumenti (previsione, corrente,
 * barografo): stessa finestra e stessi margini, così l'ora attuale e i giorni
 * cadono sulla stessa verticale in tutti e tre.
 */

export const CHART_W = 320
export const CHART_PAD_L = 30
export const CHART_PAD_R = 6
export const PAST_H = 12
export const AHEAD_H = 60

const HOUR = 3600000

export function chartWindow(now = Date.now()) {
  const t0 = now - PAST_H * HOUR
  const t1 = now + AHEAD_H * HOUR
  const sx = (t) => CHART_PAD_L + ((t - t0) / (t1 - t0)) * (CHART_W - CHART_PAD_L - CHART_PAD_R)
  // Dal punto toccato all'istante
  const tAt = (x) => Math.max(t0, Math.min(t1, t0 + ((x - CHART_PAD_L) / (CHART_W - CHART_PAD_L - CHART_PAD_R)) * (t1 - t0)))
  // Ore 06/12/18 e mezzanotti; il giorno all'inizio solo se la prima mezzanotte è lontana
  const hours = []
  const days = []
  for (let t = Math.ceil(t0 / HOUR) * HOUR; t <= t1; t += HOUR) {
    const d = new Date(t)
    const hh = d.getHours()
    if (hh === 0) days.push({ t, label: d.toLocaleDateString('it-IT', { weekday: 'short' }) })
    if ([6, 12, 18].includes(hh)) hours.push({ t, label: String(hh).padStart(2, '0') })
  }
  if (!days.length || days[0].t - t0 > 8 * HOUR) {
    days.unshift({ t: t0, label: new Date(t0).toLocaleDateString('it-IT', { weekday: 'short' }), edge: true })
  }
  return { t0, t1, now, sx, tAt, hours, days }
}

/** Le ore di una serie oraria Open-Meteo dentro la finestra (con un'ora di bordo). */
export function inWindow(hourly, win) {
  if (!hourly) return []
  return hourly
    .map((h) => ({ ...h, ms: new Date(h.t).getTime() }))
    .filter((h) => h.ms >= win.t0 - HOUR && h.ms <= win.t1 + HOUR)
}

/** Indice dell'ora più vicina a `ms`. */
export function nearestIdx(rows, ms) {
  let best = 0
  rows.forEach((r, i) => {
    if (Math.abs(r.ms - ms) < Math.abs(rows[best].ms - ms)) best = i
  })
  return best
}
