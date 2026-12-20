/*
 * Registro degli ultimi PLAY con la pioggia, per capire dall'iPad perché il
 * cursore si ferma: attesa dei dati (holdMs) o pagina occupata (slow, fps).
 * Conta solo mentre il PLAY va e scrive una volta alla fine: non pesa sulla
 * batteria, quindi resta sempre acceso. Si copia insieme ai blocchi della carta.
 */
import { serverStats } from './rainModel.js'

const KEY = 'timone.plays'
const MAX_PLAYS = 8
const MAX_STOPS = 8
const SLOW_MS = 300 // un fotogramma così in ritardo si vede

export function readPlays() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || []
  } catch {
    return []
  }
}

export function clearPlays() {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // niente da togliere
  }
}

/** Un PLAY: frame() a ogni fotogramma, end() alla fine */
export function startPlayLog({ speed, from, layers }) {
  const began = performance.now()
  const server = { ...serverStats }
  const stops = [] // { what, at (ore del cursore), ms }
  let last = began
  let frames = 0
  let hold = null
  let holdMs = 0
  let slowMs = 0
  let hidden = false
  const add = (stop) => {
    stops.push(stop)
    stops.sort((a, b) => b.ms - a.ms)
    stops.length = Math.min(stops.length, MAX_STOPS)
  }
  const closeHold = () => {
    if (hold) add({ ...hold, ms: Math.round(hold.ms) })
    hold = null
  }
  const onHide = () => {
    hidden = true
  }
  document.addEventListener('visibilitychange', onHide)
  return {
    frame(offset, waiting, progress) {
      const now = performance.now()
      const gap = now - last
      last = now
      frames++
      const at = Math.round(offset * 10) / 10
      // In secondo piano i fotogrammi si fermano: non è un blocco
      if (gap > SLOW_MS && !hidden) {
        slowMs += gap
        add({ what: 'pagina', at, ms: Math.round(gap) })
      }
      hidden = false
      if (waiting) {
        if (!hold) hold = { what: 'dati', at, loaded: progress?.done ?? null, ms: 0 }
        hold.ms += gap
        holdMs += gap
      } else closeHold()
    },
    end(offset) {
      document.removeEventListener('visibilitychange', onHide)
      closeHold()
      const ms = performance.now() - began
      if (ms < 1500) return
      const hours = serverStats.hours - server.hours
      const entry = {
        at: new Date().toLocaleString('it-IT'),
        speed,
        from: Math.round(from * 10) / 10,
        to: Math.round(offset * 10) / 10,
        secs: Math.round(ms / 100) / 10,
        fps: Math.round((frames / ms) * 10000) / 10,
        holdMs: Math.round(holdMs),
        slowMs: Math.round(slowMs),
        downloaded: hours,
        serverMsPerHour: hours ? Math.round((serverStats.ms - server.ms) / hours) : null,
        failed: serverStats.failed - server.failed,
        online: navigator.onLine,
        stops,
        layers,
      }
      try {
        localStorage.setItem(KEY, JSON.stringify([entry, ...readPlays()].slice(0, MAX_PLAYS)))
      } catch {
        // spazio pieno: questo PLAY non si registra
      }
    },
  }
}
