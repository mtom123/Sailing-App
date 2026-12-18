import L from 'leaflet'
import { haversine } from './geo.js'
import { waterRings } from './waterMask.js'

/*
 * Registrazione automatica: quando la barca si muove davvero la traccia parte
 * da sola, e si chiude dopo mezz'ora ferma. "Davvero" = almeno tre minuti tra
 * 1,5 e 25 nodi, 150 m più in là e sull'acqua (costa OpenStreetMap): a piedi
 * sul molo o in macchina non conta. Funziona con TIMONE aperto a schermo: a
 * schermo spento Safari non riceve il GPS.
 */

export const AUTO_MIN_KN = 1.5
const MAX_KN = 25
const STILL_KN = 0.8
const MOVE_MS = 3 * 60000
const MOVE_M = 150
const GAP_MS = 60000 // un buco più lungo ricomincia il conto
export const STOP_AFTER_MS = 30 * 60000

/**
 * Nuovo fix a traccia ferma. `state` ({ buffer, armed }) si conserva. Ritorna
 * i punti da cui far partire la traccia quando è ora di controllare l'acqua.
 */
export function watchDeparture(state, fix) {
  state.buffer ||= []
  if (state.armed === undefined) state.armed = true
  if (fix.sog == null) return null
  if (fix.sog < STILL_KN) {
    state.buffer = []
    state.armed = true // fermata a mano in navigazione: riparte solo dopo una sosta
    return null
  }
  const last = state.buffer[state.buffer.length - 1]
  if (!state.armed || fix.sog < AUTO_MIN_KN || fix.sog > MAX_KN) return null
  if (last && fix.ts - last.ts > GAP_MS) state.buffer = []
  if (!last || fix.ts > last.ts) state.buffer.push(fix)
  const [a] = state.buffer
  return fix.ts - a.ts >= MOVE_MS && haversine(a.lat, a.lon, fix.lat, fix.lon) >= MOVE_M ? state.buffer : null
}

/** Il punto è sull'acqua? null se la costa non si può leggere. */
export async function onWater(lat, lon) {
  const d = 0.002
  const rings = await waterRings(L.latLngBounds([lat - d, lon - d], [lat + d, lon + d]), 15).catch(() => null)
  if (!rings) return null
  let wn = 0
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [ay, ax] = ring[i]
      const [by, bx] = ring[i + 1]
      const side = (bx - ax) * (lat - ay) - (lon - ax) * (by - ay)
      if (ay <= lat) {
        if (by > lat && side > 0) wn++
      } else if (by <= lat && side < 0) wn--
    }
  }
  return wn !== 0
}

/** Ultimo momento in cui la barca si muoveva, dai punti registrati */
export function lastMoving(segments) {
  const pts = segments.flat()
  for (let i = pts.length - 1; i >= 0; i--) if (pts[i][3] != null && pts[i][3] >= STILL_KN) return pts[i][2]
  return pts[0]?.[2] ?? null
}
