/**
 * Immagini del radar e movimento della pioggia, nel worker (rainWorker.js).
 *
 * Leggere nella pagina i pixel di immagini scaricate ferma l'iPad per secondi
 * a lettura (vedi imagePixels.js), e accendendo la pioggia se ne facevano una
 * sessantina. Due worker: il movimento tra le ore della previsione non aspetta
 * le immagini. Dove i worker non disegnano si lavora nella pagina, come prima.
 */
import { motionNodes, motionOf, radarImage, radarJob } from './rainRadar.js'

const pools = {} // kind → { worker, pending }
const here = { radar: radarImage, motion: (j) => motionNodes(j.grids, j.kmPerPx, j.win) }
const inPage = new Set() // lavori che il worker non sa fare
let nextId = 0

function poolOf(kind) {
  if (pools[kind]) return pools[kind]
  const pending = new Map()
  const worker = new Worker(new URL('./rainWorker.js', import.meta.url), { type: 'module' })
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id)
    if (!p) return
    pending.delete(data.id)
    if (data.unsupported) {
      inPage.add(kind)
      here[kind](p.job).then(p.resolve, p.reject)
    } else if (data.error) p.reject(new Error(data.error))
    else p.resolve(data.result)
  }
  worker.onerror = () => {
    inPage.add(kind)
    for (const p of pending.values()) here[kind](p.job).then(p.resolve, p.reject)
    pending.clear()
  }
  return (pools[kind] = { worker, pending })
}

function run(kind, job) {
  if (inPage.has(kind)) return here[kind](job)
  try {
    const { worker, pending } = poolOf(kind)
    const id = ++nextId
    return new Promise((resolve, reject) => {
      pending.set(id, { job, resolve, reject })
      worker.postMessage({ id, kind, ...job })
    })
  } catch {
    inPage.add(kind)
    return here[kind](job)
  }
}

/** Immagine del radar sulla zona (radarImage), o null se non arriva */
export const radarMosaic = (frame, region) => run('radar', radarJob(frame, region)).catch(() => null)

/** Movimento della pioggia (motionOf), o null se non c'è niente da seguire */
export const rainMotion = (grids, kmPerPx, win) => run('motion', { grids, kmPerPx, win }).then(motionOf, () => null)
