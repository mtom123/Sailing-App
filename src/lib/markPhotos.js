import { getPhoto, putPhoto } from './markStore.js'
import { photoInfo } from './photoInfo.js'

/*
 * Foto degli avvistamenti e del diario: ridotte prima di salvarle, perché quelle della
 * fotocamera pesano molto e lo spazio dell'iPad serve anche alle carte.
 */

const MAX_SIDE = 1600
const DIARY_SIDE = 2000 // quelle del diario si stampano
const QUALITY = 0.8

async function shrink(file, maxSide) {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(img.naturalWidth * k)
    canvas.height = Math.round(img.naturalHeight * k)
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
    const { width: w, height: h } = canvas
    canvas.width = canvas.height = 0 // Safari iOS: libera subito la memoria dei canvas
    if (!blob) throw new Error('Foto non leggibile')
    return { blob, w, h }
  } finally {
    URL.revokeObjectURL(url)
  }
}

const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

/** Salva una foto e ne ritorna l'id. */
export async function addPhoto(file) {
  const id = newId()
  const { blob } = await shrink(file, MAX_SIDE)
  await putPhoto({ id, blob })
  return id
}

// Miniature: aprire decine di foto intere insieme riempirebbe la memoria
// dell'iPad. Si fanno una alla volta e restano accanto alla foto
const THUMB_SIDE = 320
let queue = Promise.resolve()
export function photoThumb(id) {
  const job = queue.then(async () => {
    const rec = await getPhoto(id)
    if (!rec) return null
    if (rec.thumb instanceof Blob) return rec.thumb
    const { blob: thumb } = await shrink(rec.blob, THUMB_SIDE)
    await putPhoto({ ...rec, thumb }).catch(() => {})
    return thumb
  })
  queue = job.catch(() => {})
  return job
}

/** Da che file viene una foto: per non metterla due volte */
export const photoSource = (file) => `${file.name}|${file.size}`

/** Salva una foto del diario: { id, w, h, src, at, lat, lon } (cruise.js) */
export async function addDiaryPhoto(file, info, side = DIARY_SIDE) {
  const id = newId()
  const { blob, w, h } = await shrink(file, side)
  await putPhoto({ id, blob })
  return { id, w, h, src: photoSource(file), ...(info ?? (await photoInfo(file))) }
}
