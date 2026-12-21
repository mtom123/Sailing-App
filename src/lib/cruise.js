/*
 * Crociera: le navigazioni del diario tra due giorni, con titolo,
 * introduzione e copertina, da cui nasce il libro (cruiseBook.js).
 * { id, title, intro, from, to ('aaaa-mm-gg'), skip: [id], cover: idFoto, updatedAt }
 * Le foto stanno nelle navigazioni (track.diary.photos), non nella crociera:
 * { id, w, h, at, lat, lon, caption, src }. Aggiungendo una navigazione o una
 * foto in quei giorni il libro la trova da solo.
 */
import { markType } from './marks.js'
import { isSighting } from './sightings.js'
import { engineFromModes } from './sailMode.js'

const DAY = 86400000
const MAX_GAP_DAYS = 5 // oltre, due navigazioni sono di crociere diverse

export const dayOf = (ms) => new Date(ms).toLocaleDateString('sv')
const noon = (day) => new Date(`${day}T12:00`).getTime()

/** Le navigazioni della crociera, dalla prima */
export function cruiseTrips(cruise, saved, all = false) {
  return saved.filter((t) => dayOf(t.start) >= cruise.from && dayOf(t.start) <= cruise.to && (all || !cruise.skip?.includes(t.id))).sort((a, b) => a.start - b.start)
}

/** Una crociera nuova: le ultime navigazioni vicine tra loro */
export function suggestCruise(saved) {
  const list = [...saved].sort((a, b) => b.start - a.start)
  let first = list[0]
  for (const t of list.slice(1)) {
    if (noon(dayOf(first.start)) - noon(dayOf(t.start)) > MAX_GAP_DAYS * DAY) break
    first = t
  }
  const last = list[0]
  return { id: `c${Date.now().toString(36)}`, title: '', intro: '', from: dayOf(first?.start ?? Date.now()), to: dayOf(last?.start ?? Date.now()), skip: [], cover: null, updatedAt: Date.now() }
}

/** "12 – 26 luglio 2026" */
export function cruiseDates({ from, to }) {
  const a = new Date(noon(from))
  const b = new Date(noon(to))
  const f = (d, o) => d.toLocaleDateString('it-IT', o)
  const full = { day: 'numeric', month: 'long', year: 'numeric' }
  if (from === to) return f(b, full)
  if (from.slice(0, 7) === to.slice(0, 7)) return `${a.getDate()} – ${f(b, full)}`
  return `${f(a, from.slice(0, 4) === to.slice(0, 4) ? { day: 'numeric', month: 'long' } : full)} – ${f(b, full)}`
}

export const cruiseName = (c) => c.title || `Crociera ${cruiseDates(c)}`

/**
 * La navigazione di una foto: l'ultima partita prima dello scatto, così le
 * foto a terra e in rada stanno con la giornata che ha portato lì. null se la
 * foto non ha data o è di un altro periodo.
 */
export function tripForPhoto(at, trips) {
  if (!at || !trips.length) return null
  const day = dayOf(at)
  if (day < dayOf(trips[0].start)) return null
  // Prima della partenza, ma lo stesso giorno: è già quella navigazione
  if (at < trips[0].start) return trips[0]
  const last = trips.filter((t) => t.start <= at).pop()
  const next = trips.find((t) => t.start > at)
  if (!next && at > (last.end ?? last.start) + 2 * DAY) return null
  return last
}

/** Le foto di una navigazione in ordine di scatto, quelle senza ora in fondo */
export const sortPhotos = (photos = []) => [...photos].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || 0)

/** Avvistamenti di una navigazione, fino alla partenza dopo: "Stenella striata (3), Tartaruga" */
export function sightingsText(trip, marks) {
  const day = dayOf(trip.start)
  const last = dayOf(trip.end ?? trip.start)
  const seen = marks.filter((m) => isSighting(m) && m.date >= day && m.date <= last)
  return seen.map((m) => `${markType(m.type).label}${m.count > 1 ? ` (${m.count})` : ''}`).join(', ')
}

const hours = (v) => {
  const n = Number(String(v ?? '').replace(',', '.'))
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null
}
export const engineReading = hours
/** Ore motore di una navigazione, o null */
/**
 * Ore motore della navigazione: dal contaore (partenza e arrivo scritti nel
 * diario) se c'è, se no dall'andatura registrata (motore e vela + motore).
 */
export function engineHours(d) {
  const a = hours(d?.oreInizio)
  const b = hours(d?.oreFine)
  if (a != null && b != null && b >= a) return b - a
  return engineFromModes(d?.modeMs)
}

/** Totali: { nm, movingMs, engine, days, maxWind, ports } */
export function cruiseTotals(trips) {
  const sum = (f) => trips.reduce((a, t) => a + (f(t) || 0), 0)
  const winds = trips.flatMap((t) => (t.diary?.log || []).map((s) => s.wind)).filter(Number.isFinite)
  return {
    nm: sum((t) => t.stats?.distanceNm),
    movingMs: sum((t) => t.stats?.movingMs),
    engine: sum((t) => engineHours(t.diary)),
    days: new Set(trips.map((t) => dayOf(t.start))).size,
    maxWind: winds.length ? Math.max(...winds) : null,
    ports: [...new Set(trips.flatMap((t) => [t.diary?.from, t.diary?.to]).filter(Boolean))],
  }
}
