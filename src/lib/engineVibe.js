/*
 * Vibrazioni dell'iPad, per capire se il motore è acceso. Le onde muovono la
 * barca sotto 1 Hz, il diesel vibra a decine di Hz: si tolgono i movimenti
 * lenti (filtro passa alto) e si misura quanto resta, ogni WINDOW_MS, in
 * millesimi di g. Due bande: sopra 3 Hz e sopra 10 Hz (Safari campiona a
 * circa 60 Hz, quindi il motore arriva "ripiegato" sotto i 30 Hz, ma arriva).
 * Funziona solo con l'iPad fissato a qualcosa di rigido e la pagina aperta.
 */

const G = 9.80665
const WINDOW_MS = 2000

// Filtro passa alto del primo ordine
function stage(cutHz) {
  const rc = 1 / (2 * Math.PI * cutHz)
  let px = null
  let py = 0
  return (x, dt) => {
    if (px == null) {
      px = x
      return 0
    }
    const a = rc / (rc + dt)
    py = a * (py + x - px)
    px = x
    return py
  }
}

// Tre in fila: le onde, molto più forti del motore, devono sparire davvero
function highPass(cutHz) {
  const f = [stage(cutHz), stage(cutHz), stage(cutHz)]
  return (x, dt) => f.reduce((v, g) => g(v, dt), x)
}

/** Serve un tocco: su iPad il permesso si chiede da un gesto dell'utente */
export async function askMotion() {
  const DM = window.DeviceMotionEvent
  if (!DM) return 'unsupported'
  if (typeof DM.requestPermission !== 'function') return 'granted'
  try {
    return await DM.requestPermission()
  } catch {
    return 'denied'
  }
}

/**
 * Misura continua: onWindow({ t, low, high, hz, n }) ogni due secondi, con low
 * = vibrazione sopra 3 Hz e high = sopra 10 Hz, in mg (valore efficace).
 * Ritorna la funzione per fermare.
 */
export function watchVibration(onWindow) {
  const filters = { 3: [highPass(3), highPass(3), highPass(3)], 10: [highPass(10), highPass(10), highPass(10)] }
  let sum = { 3: 0, 10: 0 }
  let n = 0
  let start = null
  let last = null
  const onMotion = (e) => {
    const acc = e.acceleration?.x != null ? e.acceleration : e.accelerationIncludingGravity
    if (acc?.x == null) return
    const now = performance.now()
    const dt = e.interval > 0 ? (e.interval > 1 ? e.interval / 1000 : e.interval) : last != null ? (now - last) / 1000 : 1 / 60
    last = now
    start ??= now
    const v = [acc.x, acc.y, acc.z]
    for (const cut of [3, 10]) {
      let s = 0
      v.forEach((x, i) => {
        const y = filters[cut][i](x, dt)
        s += y * y
      })
      sum[cut] += s
    }
    n++
    if (now - start >= WINDOW_MS) {
      const mg = (s) => Math.round((Math.sqrt(s / n) / G) * 1000 * 10) / 10
      onWindow({ t: Date.now(), low: mg(sum[3]), high: mg(sum[10]), hz: Math.round((n * 1000) / (now - start)), n })
      sum = { 3: 0, 10: 0 }
      n = 0
      start = now
    }
  }
  window.addEventListener('devicemotion', onMotion)
  return () => window.removeEventListener('devicemotion', onMotion)
}

// ------------------------------------------------------------ la prova

export const TEST_LABELS = [
  { id: 'fermo', label: 'SPENTO, FERMI', off: true },
  { id: 'vela', label: 'SPENTO, A VELA', off: true },
  { id: 'minimo', label: 'MOTORE AL MINIMO', off: false },
  { id: 'moto', label: 'MOTORE IN NAVIGAZIONE', off: false },
]

const pct = (list, p) => {
  if (!list.length) return null
  const s = [...list].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]
}

/** Per ogni situazione: quante misure, mediana e i due estremi (10% e 90%) */
export function testSummary(samples) {
  const out = {}
  for (const l of TEST_LABELS) {
    const list = samples.filter((s) => s.k === l.id)
    out[l.id] = {
      n: list.length,
      low: list.length ? { p10: pct(list.map((s) => s.low), 0.1), med: pct(list.map((s) => s.low), 0.5), p90: pct(list.map((s) => s.low), 0.9) } : null,
      high: list.length ? { p10: pct(list.map((s) => s.high), 0.1), med: pct(list.map((s) => s.high), 0.5), p90: pct(list.map((s) => s.high), 0.9) } : null,
    }
  }
  return out
}

/**
 * Si separano? Per ogni banda: il più alto dei casi a motore spento (90%) e il
 * più basso a motore acceso (10%). Se c'è spazio in mezzo, la soglia sta lì.
 */
export function testVerdict(sum) {
  const res = {}
  for (const band of ['low', 'high']) {
    const off = TEST_LABELS.filter((l) => l.off && sum[l.id][band]).map((l) => sum[l.id][band].p90)
    const on = TEST_LABELS.filter((l) => !l.off && sum[l.id][band]).map((l) => sum[l.id][band].p10)
    if (!off.length || !on.length) {
      res[band] = null
      continue
    }
    const top = Math.max(...off)
    const bottom = Math.min(...on)
    res[band] = { top, bottom, ratio: top > 0 ? bottom / top : Infinity, ok: bottom > top * 1.5, threshold: Math.round(((top + bottom) / 2) * 10) / 10 }
  }
  return res
}
