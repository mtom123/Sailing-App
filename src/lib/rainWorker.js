/**
 * Lavoro pesante della pioggia, fuori dalla pagina (lato pagina: rainJobs.js).
 * Messaggi { id, kind }:
 * - 'radar' (radarJob): immagine composta e letta → { id, result } (radarImage)
 * - 'motion' ({ grids, kmPerPx, win }) → { id, result } (motionNodes)
 * Errori: { id, error }; browser senza fogli nei worker: { id, unsupported }.
 */
import { motionNodes, radarImage } from './rainRadar.js'

self.onmessage = async ({ data: { id, kind, ...job } }) => {
  try {
    if (kind === 'motion') {
      self.postMessage({ id, result: await motionNodes(job.grids, job.kmPerPx, job.win) })
      return
    }
    if (typeof OffscreenCanvas === 'undefined' || !new OffscreenCanvas(1, 1).getContext('2d')) {
      self.postMessage({ id, unsupported: true })
      return
    }
    const r = await radarImage(job)
    self.postMessage({ id, result: r }, r ? [r.img, r.grid.v.buffer, r.rates.buffer, r.wet.buffer] : [])
  } catch (e) {
    self.postMessage({ id, error: String(e?.message || e) })
  }
}
