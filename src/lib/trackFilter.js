import { haversine } from './geo.js'

/*
 * Filtro dei fix GPS per la traccia. Sull'iPad, quando il GPS vede poco cielo
 * (in cabina, in porto tra i moli), iOS ripiega sul Wi-Fi e sulle celle: la
 * posizione salta di centinaia di metri, spesso sulla costa dove sono le reti,
 * e torna indietro. Una barca non lo fa.
 *
 * Ogni fix si confronta con l'ultima posizione buona (non con l'ultimo punto
 * registrato, che da fermi può avere minuti): se per arrivarci servirebbe più
 * di MAX_KN, tolte le incertezze dei due fix, è un salto e si scarta. Se però
 * i fix "impossibili" continuano e sono coerenti tra loro, era la posizione
 * buona a essere sbagliata (o c'è stato un buco lungo): si riparte da lì.
 */

export const MAX_ACCURACY_M = 35
const MAX_KN = 30 // anche il tender a tutto gas
const KN_MS = 0.514444
const DEFAULT_ACC_M = 25 // fix vecchi senza precisione salvata
const CONFIRM = 4 // fix coerenti per accettare una posizione nuova

const accOf = (f) => (Number.isFinite(f.acc) ? f.acc : DEFAULT_ACC_M)

/** Il salto da `a` a `b` è fisicamente possibile per la barca? */
export function plausible(a, b) {
  const dt = Math.max(0, (b.ts - a.ts) / 1000)
  const d = haversine(a.lat, a.lon, b.lat, b.lon)
  return d <= MAX_KN * KN_MS * dt + accOf(a) + accOf(b) + 10
}

/**
 * Filtro dal vivo. `state` si conserva tra un fix e l'altro ({} all'inizio).
 * Ritorna 'ok' (fix buono), 'jump' (scartato) o 'reset' (posizione nuova
 * confermata: la traccia riparte con un tratto nuovo, senza la linea del salto).
 */
export function screenFix(state, fix) {
  if (!state.good) {
    state.good = fix
    state.pending = []
    return 'ok'
  }
  if (plausible(state.good, fix)) {
    state.good = fix
    state.pending = []
    return 'ok'
  }
  const p = state.pending
  if (p.length && !plausible(p[p.length - 1], fix)) state.pending = [fix]
  else p.push(fix)
  if (state.pending.length >= CONFIRM) {
    state.good = fix
    state.pending = []
    return 'reset'
  }
  return 'jump'
}

const toFix = ([lat, lon, ts, , acc]) => ({ lat, lon, ts, acc })

/**
 * Pulisce una traccia già registrata ([[[lat, lon, ts, sog, acc]]]): prima le
 * "punte" che vanno lontano e tornano subito dov'erano, poi la stessa regola
 * della velocità del filtro dal vivo. Non tocca i dati salvati: serve per disegnare,
 * per le statistiche e per il GPX.
 */
export function cleanSegments(segments) {
  const out = []
  for (const seg of segments || []) {
    const state = {}
    let cur = []
    // Prima le punte (si vedono dalla forma), poi la regola della velocità
    for (const pt of despike(seg)) {
      const r = screenFix(state, toFix(pt))
      if (r === 'jump') continue
      if (r === 'reset') {
        // I fix che hanno confermato la posizione nuova aprono il tratto
        if (cur.length) out.push(cur)
        cur = []
      }
      cur.push(pt)
    }
    if (cur.length) out.push(cur)
  }
  return out.filter((s) => s.length)
}

const SPIKE_LEG_M = 150
const SPIKE_RUN = 3 // fino a tre punti di fila

/**
 * Toglie le "punte": da uno a tre punti di fila che vanno lontano (oltre
 * SPIKE_LEG_M da entrambi i vicini) mentre i vicini restano vicini tra loro.
 * Una barca vera che si allontana e torna lascia decine di punti, non tre;
 * e un punto dove il GPS misurava velocità (sopra 1 nodo) non si tocca: era
 * una barca in moto con pochi fix, non un salto del Wi-Fi.
 */
export function despike(seg) {
  if (seg.length < 3) return seg
  let pts = seg
  for (let pass = 0; pass < 3; pass++) {
    const keep = [pts[0]]
    let removed = false
    let i = 1
    while (i < pts.length - 1) {
      const a = keep[keep.length - 1]
      let run = 0
      for (let k = 1; k <= SPIKE_RUN && i + k < pts.length; k++) {
        const b = pts[i + k]
        const ab = haversine(a[0], a[1], b[0], b[1])
        const out = pts.slice(i, i + k)
        const far = out.every(
          (p) => !(p[3] > 1) && haversine(a[0], a[1], p[0], p[1]) > SPIKE_LEG_M && haversine(p[0], p[1], b[0], b[1]) > SPIKE_LEG_M
        )
        const legIn = haversine(a[0], a[1], out[0][0], out[0][1])
        const legOut = haversine(out[k - 1][0], out[k - 1][1], b[0], b[1])
        if (far && ab < 0.35 * Math.min(legIn, legOut)) {
          run = k
          break
        }
      }
      if (run) {
        removed = true
        i += run
        continue
      }
      keep.push(pts[i])
      i++
    }
    // L'ultimo punto non ha un dopo: si scarta se è lontano e ci si arriva solo a più di 15 nodi
    const last = pts[pts.length - 1]
    const prev = keep[keep.length - 1]
    const dLast = haversine(prev[0], prev[1], last[0], last[1])
    const knLast = (dLast / Math.max(1, (last[2] - prev[2]) / 1000)) / KN_MS
    if (pts.length > 1 && !(dLast > SPIKE_LEG_M && knLast > 15 && !(last[3] > 1))) keep.push(last)
    pts = keep
    if (!removed) break
  }
  return pts
}
