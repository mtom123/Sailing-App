import { optimalTwa, solvePolar, vmg } from '../routing/polarSolver.js'

/*
 * Vento sulla barca senza sensori in testa d'albero: il vento reale viene
 * dalla previsione nel punto dove si è (o dalla centralina, se c'è), la corsa
 * della barca dal GPS (SOG e COG). Il vento apparente è la somma dei due:
 * quello che si sente a bordo e che vede il segnavento.
 *
 * Angoli da -180 a 180, positivi a dritta (vento che arriva da destra).
 * Senza centralina la prua è la rotta sul fondo: con corrente o scarroccio
 * l'angolo è indicativo. Fermi (sotto 0,8 nodi) la rotta non c'è e gli
 * angoli nemmeno: resta il vento reale.
 */

const MOVING_KN = 0.8
const rad = Math.PI / 180
const norm180 = (a) => ((a % 360) + 540) % 360 - 180

/** Apparente da reale e corsa: { awa, aws } (twa rispetto alla prua). */
export function apparentFromTrue(tws, twa, speed) {
  const x = tws * Math.cos(twa * rad) + speed // avanti
  const y = tws * Math.sin(twa * rad) // a dritta
  return { awa: Math.atan2(y, x) / rad, aws: Math.hypot(x, y) }
}

/**
 * { tws, twd, twa, awa, aws, sog, cog, moving, vmg, target, perf, beat, run, measured }
 * true: { tws, twd } vento reale; boat: { sog, cog }; skApparent: { awa, aws } dalla centralina.
 */
export function windOnBoard({ tws, twd, sog, cog, heading, skApparent, polarKey, measured = false }) {
  if (!Number.isFinite(tws) || !Number.isFinite(twd)) return null
  const hdg = Number.isFinite(heading) ? heading : cog
  const moving = Number.isFinite(sog) && sog >= MOVING_KN && Number.isFinite(hdg)
  const out = { tws, twd, sog: Number.isFinite(sog) ? sog : null, cog: Number.isFinite(cog) ? cog : null, moving, measured }
  // Angoli ottimali della polare con questo vento: bolina e poppa (VMG)
  out.beat = optimalTwa(polarKey, tws, 0)
  let run = 180
  let best = -Infinity
  for (let a = 120; a <= 180; a += 1) {
    const v = -vmg(polarKey, tws, a)
    if (v > best) {
      best = v
      run = a
    }
  }
  out.run = run
  if (!moving) {
    Object.assign(out, { twa: null, awa: null, aws: tws, vmg: null, target: null, perf: null })
    if (skApparent) Object.assign(out, skApparent)
    return out
  }
  out.twa = norm180(twd - hdg)
  const app = skApparent || apparentFromTrue(tws, out.twa, sog)
  out.awa = app.awa
  out.aws = app.aws
  out.vmg = sog * Math.cos(out.twa * rad) // + verso il vento, − sottovento
  out.target = solvePolar(polarKey, tws, Math.abs(out.twa))
  out.perf = out.target > 0.5 ? sog / out.target : null
  return out
}
