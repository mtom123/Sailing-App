/*
 * Andatura della navigazione: vela, vela e motore, motore. Si sceglie alla
 * partenza e si cambia quando serve; ogni cambio è { t, m } nell'elenco
 * `modes` della traccia. La prima scelta vale dall'inizio (la si fa qualche
 * minuto dopo essere partiti). Le ore motore contano motore e vela + motore,
 * solo mentre si registra: le pause non contano.
 */

export const MODES = [
  { id: 'vela', label: 'VELA', long: 'Vela' },
  { id: 'mix', label: 'VELA + MOTORE', long: 'Vela + motore' },
  { id: 'motore', label: 'MOTORE', long: 'Motore' },
]

export const modeLabel = (id) => MODES.find((m) => m.id === id)?.long ?? ''

/** L'andatura in corso: l'ultima scelta, o null */
export const currentMode = (modes) => (modes?.length ? modes[modes.length - 1].m : null)

/** Una scelta in più; la stessa di adesso non si ripete */
export function addMode(modes = [], m, t = Date.now()) {
  if (!MODES.some((x) => x.id === m) || currentMode(modes) === m) return modes
  return [...modes, { t, m }]
}

/**
 * Tempo per andatura sui tratti registrati: { vela, mix, motore } in ms.
 * end: oltre non si conta (la sosta tolta quando la traccia si chiude da sola).
 */
export function modeTimes(modes, segments, end = Infinity) {
  const out = { vela: 0, mix: 0, motore: 0 }
  if (!modes?.length) return out
  const list = [...modes].sort((a, b) => a.t - b.t)
  for (const seg of segments || []) {
    if (seg.length < 2) continue
    const a = seg[0][2]
    const b = Math.min(seg[seg.length - 1][2], end)
    for (let i = 0; i < list.length; i++) {
      const from = i === 0 ? -Infinity : list[i].t
      const to = i + 1 < list.length ? list[i + 1].t : Infinity
      const ms = Math.min(b, to) - Math.max(a, from)
      if (ms > 0 && out[list[i].m] != null) out[list[i].m] += ms
    }
  }
  return out
}

/** Ore motore dai tempi per andatura, o null se l'andatura non c'è */
export const engineFromModes = (ms) => (ms && ms.mix + ms.motore + ms.vela > 0 ? (ms.mix + ms.motore) / 3600000 : null)
