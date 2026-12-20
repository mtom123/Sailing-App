/*
 * Quando e dove è stata scattata una foto, dai dati EXIF del JPEG: così ogni
 * foto finisce da sola nella giornata giusta del diario. L'ora è quella della
 * fotocamera, senza fuso: si legge come ora di qui. { at, lat, lon } o {}
 * (le foto passate da WhatsApp e gli screenshot non hanno più questi dati).
 */

const HEAD_BYTES = 256 * 1024 // l'EXIF sta all'inizio

function parse(buf) {
  const v = new DataView(buf)
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return {}
  let p = 2
  while (p + 10 < v.byteLength) {
    const marker = v.getUint16(p)
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return {}
    if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) return readTiff(v, p + 10)
    p += 2 + v.getUint16(p + 2)
  }
  return {}
}

function readTiff(v, base) {
  const le = v.getUint16(base) === 0x4949
  const u16 = (o) => v.getUint16(base + o, le)
  const u32 = (o) => v.getUint32(base + o, le)
  const dir = (at) => {
    const tags = {}
    for (let i = 0, n = u16(at); i < n; i++) {
      const e = at + 2 + i * 12
      tags[u16(e)] = { count: u32(e + 4), value: e + 8, at: () => u32(e + 8) }
    }
    return tags
  }
  const text = (t) => {
    if (!t) return ''
    const from = t.count > 4 ? t.at() : t.value
    let s = ''
    for (let i = 0; i < t.count; i++) {
      const c = v.getUint8(base + from + i)
      if (c) s += String.fromCharCode(c)
    }
    return s
  }
  const main = dir(u32(4))
  const out = {}
  const exif = main[0x8769] ? dir(main[0x8769].at()) : {}
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(text(exif[0x9003]) || text(exif[0x9004]) || text(main[0x0132]))
  if (m) {
    const at = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime()
    if (at > 0) out.at = at
  }
  if (main[0x8825]) {
    const gps = dir(main[0x8825].at())
    const angle = (t) => {
      const o = t.at()
      const r = (k) => u32(o + k * 8) / (u32(o + k * 8 + 4) || 1)
      return r(0) + r(1) / 60 + r(2) / 3600
    }
    if (gps[2]?.count === 3 && gps[4]?.count === 3) {
      const lat = angle(gps[2]) * (text(gps[1]).startsWith('S') ? -1 : 1)
      const lon = angle(gps[4]) * (text(gps[3]).startsWith('W') ? -1 : 1)
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)) Object.assign(out, { lat, lon })
    }
  }
  return out
}

export async function photoInfo(file) {
  try {
    return parse(await file.slice(0, HEAD_BYTES).arrayBuffer())
  } catch {
    return {} // dati assenti o rovinati: la foto va bene lo stesso
  }
}
