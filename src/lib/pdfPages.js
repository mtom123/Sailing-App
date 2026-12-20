/*
 * PDF fatto di pagine intere come immagini JPEG: il formato le accetta così
 * come sono, quindi basta scrivere l'indice. pages: [{ blob, w, h (pixel) }],
 * foglio A4 in punti.
 */
export const A4 = { w: 595.28, h: 841.89 }

export function pagesToPdf(pages, title) {
  const parts = []
  const offsets = []
  let size = 0
  const put = (chunk) => {
    const c = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk
    parts.push(c)
    size += c.byteLength ?? c.size
  }
  const obj = (n, ...chunks) => {
    offsets[n] = size
    put(`${n} 0 obj\n`)
    chunks.forEach(put)
    put('\nendobj\n')
  }
  // Titolo in UTF-16: gli accenti restano
  const hex = [...`\ufeff${title}`].map((c) => c.codePointAt(0)).flatMap((c) => (c > 0xffff ? [0xd800 + ((c - 0x10000) >> 10), 0xdc00 + ((c - 0x10000) & 0x3ff)] : [c])).map((c) => c.toString(16).padStart(4, '0')).join('')
  put('%PDF-1.4\n')
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 3} 0 R`).join(' ')}] >>`)
  obj(3, `<< /Title <${hex}> /Creator (TIMONE) >>`)
  pages.forEach(({ blob, w, h }, i) => {
    const n = 4 + i * 3
    const draw = `q ${A4.w} 0 0 ${A4.h} 0 0 cm /P Do Q`
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << /P ${n + 1} 0 R >> >> /Contents ${n + 2} 0 R >>`)
    obj(n + 1, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${blob.size} >>\nstream\n`, blob, '\nendstream')
    obj(n + 2, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`)
  })
  const start = size
  put(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`)
  put(`trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF\n`)
  return new Blob(parts, { type: 'application/pdf' })
}
