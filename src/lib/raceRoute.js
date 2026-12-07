import { solvePolar } from '../routing/polarSolver.js'
import { sampleCurrent, sampleWind } from '../routing/isochroneEngine.js'
import { haversine } from './geo.js'

/*
 * Rotta ideale verso la boa, per distanze da regata (il routing a isocrone
 * lavora a passi di 30 minuti, adatto alle traversate).
 *
 * A ogni passo si prendono vento e corrente in quel punto e a quell'ora e la
 * velocità sul fondo per ogni prua dalla polare della barca; la coppia di prue
 * che arriva prima alla boa dà gli angoli di VMG (bolina o poppa) o la prua
 * diritta quando si può. Così i salti di vento previsti spostano le virate.
 *
 * Bordeggiando il tempo dipende poco dall'ordine dei bordi, molto dal rischio:
 * andare fino alla lay-line con un bordo solo (Genova → Capo Corso con 7 nodi
 * da nord: 35 miglia verso ovest) paga caro un salto di vento. Quindi si
 * simulano più strategie sulla previsione, ognuna con le due mure di
 * partenza:
 * - diritti sulla boa, se l'angolo al vento lo permette;
 * - bordi dentro un cono stretto, medio o largo attorno alla linea diretta
 *   (arrivati al bordo del cono si cambiano le mure);
 * - fino alla lay-line.
 * Ogni virata costa ~45 s e ogni strambata ~30 s. Vince la più rapida; ma tra
 * quelle entro l'1,5% (almeno 2 minuti) si prende la più corta e con meno
 * manovre: la previsione non è così precisa da valere miglia in più per l'1%.
 */

const HEADING_STEP = 2
const STEP_H = 0.5 // ogni mezz'ora si rilegge il vento
const MAX_STEPS = 96
const ARRIVED_NM = 0.02
const MIN_SPEED_KN = 0.3
const SAME_LEG_DEG = 8 // prue così vicine sono lo stesso bordo
const TINY_LEG_MS = 60000 // l'ultimo aggiustamento sulla boa non è un bordo
const LIVE_WIND_MS = 30 * 60 * 1000 // il vento misurato vale per la prima mezz'ora
const CONE_MIN_NM = 1 // vicino alla boa il cono non si stringe sotto il miglio
const TACK_MS = 45000 // tempo perso in una virata (barca da crociera)
const GYBE_MS = 30000 // e in una strambata
const SAME_TIME = 0.015 // strategie entro l'1,5%…
const SAME_TIME_MIN_MS = 120000 // …o 2 minuti sono "lo stesso tempo"
// cone: scarto massimo dalla linea diretta in frazione della distanza dalla boa
const STRATEGIES = [
  { kind: 'direct', label: 'diritti sulla boa' },
  { kind: 'cone', cone: 0.1, label: 'bordi vicini alla linea diretta' },
  { kind: 'cone', cone: 0.2, label: 'bordi nel cono' },
  { kind: 'cone', cone: 0.35, label: 'bordi larghi' },
  { kind: 'cone', cone: Infinity, label: 'fino alla lay-line' },
]
const rad = Math.PI / 180

// Velocità sul fondo (kn, x verso est, y verso nord) per ogni prua utile
function groundVelocities(polarKey, wind, current) {
  const cu = current.speed * Math.sin(current.dir * rad)
  const cv = current.speed * Math.cos(current.dir * rad)
  const out = []
  for (let h = 0; h < 360; h += HEADING_STEP) {
    const twa = Math.abs(((wind.dir - h + 540) % 360) - 180)
    const bs = solvePolar(polarKey, wind.speed, twa)
    if (bs < MIN_SPEED_KN) continue
    out.push({ h, x: bs * Math.sin(h * rad) + cu, y: bs * Math.cos(h * rad) + cv })
  }
  return out
}

// Coppia di prue più rapida per coprire (dx, dy) miglia: t1·v1 + t2·v2 = D
function bestPair(vels, dx, dy) {
  let best = null
  for (let i = 0; i < vels.length; i++) {
    const a = vels[i]
    for (let j = i; j < vels.length; j++) {
      const b = vels[j]
      const det = a.x * b.y - a.y * b.x
      if (Math.abs(det) < 1e-6) continue
      const t1 = (dx * b.y - dy * b.x) / det
      const t2 = (a.x * dy - a.y * dx) / det
      if (t1 < 0 || t2 < 0) continue
      if (!best || t1 + t2 < best.total) best = { a, b, t1, t2, total: t1 + t2 }
    }
  }
  return best
}

// La prua la cui velocità sul fondo punta diritta sulla boa (scarto ≤ 1,5°)
function straightOn(vels, dx, dy) {
  const want = Math.atan2(dx, dy)
  let best = null
  for (const v of vels) {
    const gap = Math.abs(((Math.atan2(v.x, v.y) - want) / rad + 540) % 360 - 180)
    if (gap <= 1.5 && (!best || gap < best.gap)) best = { v, gap }
  }
  return best?.v || null
}

const headingGap = (a, b) => Math.abs(((a - b + 540) % 360) - 180)

/** Simula una strategia sulla previsione: i passi [{ lat, lon, heading, … }] o { error }. */
function simulate({ from, mark, nowMs, startMs, heading, grib, currentField, liveWind, polarKey }, strategy, flip) {
  let { lat, lon } = from
  let t = startMs
  let prev = heading
  let first = true
  const raw = []
  // Linea diretta dalla partenza del tratto alla boa (miglia, x est, y nord, origine sulla boa)
  const cos0 = Math.cos(mark.lat * rad)
  const ax = (from.lon - mark.lon) * 60 * cos0
  const ay = (from.lat - mark.lat) * 60
  const aLen = Math.hypot(ax, ay) || 1
  const ux = ax / aLen
  const uy = ay / aLen
  const offLine = (la, lo) => ux * ((la - mark.lat) * 60) - uy * ((lo - mark.lon) * 60 * cos0) // + a sinistra della linea

  for (let step = 0; step < MAX_STEPS; step++) {
    const distNm = haversine(lat, lon, mark.lat, mark.lon) / 1852
    if (distNm < ARRIVED_NM) break
    const cosLat = Math.cos(lat * rad)
    const dx = (mark.lon - lon) * 60 * cosLat
    const dy = (mark.lat - lat) * 60
    const wind = liveWind && t - nowMs < LIVE_WIND_MS ? liveWind : sampleWind(grib, lat, lon, t)
    if (!wind?.speed || wind.speed < 1) return { error: 'Serve il vento: previsione non disponibile o calma' }
    const current = sampleCurrent(currentField, lat, lon, t)
    const vels = groundVelocities(polarKey, wind, current)

    let v
    let legH
    if (strategy.kind === 'direct') {
      v = straightOn(vels, dx, dy)
      if (!v) return { error: 'Diritti sulla boa non si va' }
      legH = distNm / Math.max(MIN_SPEED_KN, Math.hypot(v.x, v.y))
    } else {
      const pair = bestPair(vels, dx, dy)
      if (!pair) return { error: 'Nessuna rotta possibile con questo vento' }
      // Un bordo trascurabile è una rotta diritta. Altrimenti si continua
      // sulle mure attuali, per non virare senza motivo, finché si resta nel cono
      let useA = pair.t1 >= pair.t2
      if (Math.min(pair.t1, pair.t2) > pair.total * 0.03) {
        const aFirst = prev == null || headingGap(pair.a.h, prev) <= headingGap(pair.b.h, prev)
        useA = first && flip ? !aFirst : aFirst
        const off = offLine(lat, lon)
        const away = (w) => Math.sign(off) * (ux * w.y - uy * w.x) > 0
        if (Math.abs(off) > Math.max(CONE_MIN_NM, strategy.cone * distNm) && away(useA ? pair.a : pair.b)) useA = !useA
      }
      v = useA ? pair.a : pair.b
      legH = useA ? pair.t1 : pair.t2
    }
    first = false

    const dtH = Math.min(legH, STEP_H)
    const nextLat = lat + (v.y * dtH) / 60
    const nextLon = lon + (v.x * dtH) / (60 * cosLat)
    const twa = ((wind.dir - v.h + 540) % 360) - 180
    raw.push({ lat, lon, heading: v.h, toLat: nextLat, toLon: nextLon, ms: dtH * 3600000, twa: Math.abs(twa), tws: wind.speed, side: twa >= 0 ? 'dritta' : 'sinistra' })
    lat = nextLat
    lon = nextLon
    t += dtH * 3600000
    prev = v.h
  }

  if (haversine(lat, lon, mark.lat, mark.lon) / 1852 >= ARRIVED_NM * 3) return { error: 'Boa troppo lontana per questo calcolo' }
  return { raw }
}

// Passi sulla stessa prua → un bordo solo; manovre e tempo perso a farle
function summarize(raw, from, mark) {
  const legs = []
  for (const s of raw) {
    const last = legs[legs.length - 1]
    if (last && (headingGap(last.heading, s.heading) < SAME_LEG_DEG || s.ms < TINY_LEG_MS)) {
      last.ms += s.ms
      last.toLat = s.toLat
      last.toLon = s.toLon
    } else {
      legs.push({ ...s })
    }
  }
  const points = [{ lat: from.lat, lon: from.lon }]
  const turns = [] // dove si cambiano le mure; un salto di vento sulle stesse mure non conta
  let lostMs = 0
  legs.forEach((l, i) => {
    points.push({ lat: l.toLat, lon: l.toLon })
    l.distNm = haversine(l.lat, l.lon, l.toLat, l.toLon) / 1852
    if (i > 0 && legs[i - 1].side !== l.side) {
      turns.push({ lat: l.lat, lon: l.lon })
      lostMs += (legs[i - 1].twa + l.twa) / 2 > 90 ? GYBE_MS : TACK_MS
    }
  })
  points[points.length - 1] = { lat: mark.lat, lon: mark.lon }
  const sailMs = legs.reduce((sum, l) => sum + l.ms, 0)
  return {
    points,
    legs,
    totalMs: sailMs + lostMs,
    lostMs,
    distNm: legs.reduce((sum, l) => sum + l.distNm, 0),
    turns,
    downwind: legs.every((l) => l.twa > 90),
  }
}

// La più rapida; tra quelle a pari tempo la più corta, e a pari strada
// (entro l'1,5%) quella con meno manovre
function pick(cands) {
  if (!cands.length) return null
  const fastest = Math.min(...cands.map((c) => c.totalMs))
  const sameTime = cands.filter((c) => c.totalMs <= fastest + Math.max(SAME_TIME * fastest, SAME_TIME_MIN_MS))
  const shortest = Math.min(...sameTime.map((c) => c.distNm))
  return sameTime
    .filter((c) => c.distNm <= shortest * (1 + SAME_TIME) + 0.1)
    .sort((a, b) => a.turns.length - b.turns.length || a.distNm - b.distNm || a.totalMs - b.totalMs)[0]
}

/**
 * { points, legs: [{ heading, distNm, ms, twa, tws, side }], turns: [{ lat, lon }],
 * downwind, totalMs (con le manovre), lostMs, distNm, strategy, alternatives } oppure { error }.
 * flip: la strategia scelta porta su terra o bassi fondali, si prende la
 * migliore che parte con le altre mure.
 */
export function solveRaceRoute({ flip = false, ...opts }) {
  const o = { ...opts, startMs: opts.startMs ?? opts.nowMs }
  const cands = []
  let error = null
  for (const strategy of STRATEGIES) {
    for (const f of strategy.kind === 'direct' ? [false] : [false, true]) {
      const sim = simulate(o, strategy, f)
      if (sim.error) {
        if (strategy.kind !== 'direct') error = error || sim.error
        continue
      }
      const sum = summarize(sim.raw, o.from, o.mark)
      cands.push({ ...sum, strategy: sum.turns.length ? strategy.label : 'diritti sulla boa', kind: strategy.kind, cone: strategy.cone, firstSide: sim.raw[0]?.side })
    }
  }
  let best = pick(cands)
  if (best && flip) {
    // Le altre mure; se si parte per forza così, la migliore che fa un'altra strada
    const other = cands.filter((c) => c.firstSide !== best.firstSide)
    best = pick(other.length ? other : cands.filter((c) => Math.abs(c.distNm - best.distNm) > 0.05))
  }
  if (!best) return { error: error || 'Nessuna rotta possibile con questo vento' }
  const { firstSide, ...route } = best
  // Le strategie confrontate, per vedere quanto si guadagna o si perde
  route.alternatives = cands.map((c) => ({ strategy: c.strategy, kind: c.kind, cone: c.cone, firstSide: c.firstSide, totalMs: c.totalMs, distNm: c.distNm, turns: c.turns.length }))
  return route
}

/**
 * Tutto il percorso che resta, un tratto per ogni punto: ogni tratto parte
 * all'ora di arrivo del precedente, con il vento di quel momento.
 * { segments, points, turns, totalMs, distNm } oppure { error }. flips[i]:
 * il tratto i inizia con le altre mure.
 */
export function solveRaceCourse({ from, targets, nowMs, heading, flips = [], ...conditions }) {
  const segments = []
  let pos = from
  let startMs = nowMs
  let prev = heading
  for (let i = 0; i < targets.length; i++) {
    const seg = solveRaceRoute({ ...conditions, from: pos, mark: targets[i], nowMs, startMs, heading: prev, flip: !!flips[i] })
    if (seg.error) return seg
    segments.push(seg)
    pos = targets[i]
    startMs += seg.totalMs
    prev = seg.legs[seg.legs.length - 1]?.heading ?? prev
  }
  return {
    segments,
    points: segments.flatMap((seg, i) => (i === 0 ? seg.points : seg.points.slice(1))),
    turns: segments.flatMap((seg) => seg.turns),
    totalMs: startMs - nowMs,
    distNm: segments.reduce((sum, seg) => sum + seg.distNm, 0),
  }
}
