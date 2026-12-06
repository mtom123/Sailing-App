import { depthAt } from './depthAt.js'
import { chartDepthAt } from './chartHazards.js'
import { formatDepth } from '../components/v2/DepthHover.jsx'

/*
 * Il fondale in un punto, dalla fonte migliore che c'è:
 * 1. Shom (Francia): un numero, preciso;
 * 2. Carta TIMONE: la quota scritta lì vicino, o la stima tra le due
 *    batimetriche ai lati (≈11 m), o almeno la fascia (8–10 m);
 * 3. EMODnet, il modello europeo, lontano dalla costa (≈).
 * shallowBy: il valore con cui giudicare l'acqua bassa, sempre il meno profondo.
 * { text, depth, shallowBy, source, label, sure } oppure null.
 */
export async function depthHere(lat, lon) {
  const [model, chart] = await Promise.all([depthAt(lat, lon).catch(() => null), chartDepthAt(lat, lon).catch(() => null)])
  if (model?.source === 'Shom') {
    return { text: formatDepth(model.depth), depth: model.depth, shallowBy: model.depth, source: 'Shom', label: 'carta', sure: true }
  }
  if (chart) {
    // Una quota a pochi metri dice più della fascia, ma mai più profonda della fascia
    if (chart.sounding != null && chart.sounding <= chart.max) {
      const d = Math.max(chart.sounding, chart.min)
      return { text: formatDepth(d), depth: d, shallowBy: Math.min(d, chart.min || d), source: 'Carta', label: 'carta', sure: true }
    }
    // Tra due batimetriche: la stima in proporzione alle distanze (≈), che
    // dice più della fascia; l'allarme guarda sempre il lato basso della fascia
    if (chart.between != null) {
      const d = chart.between < 10 ? Math.round(chart.between * 2) / 2 : Math.round(chart.between)
      return { text: `≈${formatDepth(d)}`, depth: d, shallowBy: Math.min(d, chart.min), source: 'Carta', label: 'batimetriche', sure: true }
    }
    return {
      text: `${formatDepth(chart.min)}–${formatDepth(chart.max)}`,
      depth: chart.min,
      shallowBy: chart.min,
      source: 'Carta',
      label: 'carta',
      sure: true,
    }
  }
  if (model?.reliable) {
    return { text: `≈${formatDepth(model.depth)}`, depth: model.depth, shallowBy: model.depth, source: 'EMODnet', label: 'modello', sure: false }
  }
  return null
}
