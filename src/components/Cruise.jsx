import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Camera, ChevronLeft, ChevronRight, Share, Trash2, X } from 'lucide-react'
import { Field } from './Diary.jsx'
import DiaryPhotos from './DiaryPhotos.jsx'
import { bookPdf, drawPage, planBook } from '../lib/cruiseBook.js'
import { cruiseDates, cruiseName, cruiseTotals, cruiseTrips } from '../lib/cruise.js'
import { tripTitle } from '../lib/diary.js'
import { shareFile } from '../lib/route.js'
import { addDiaryPhoto, photoThumb } from '../lib/markPhotos.js'
import { deletePhotos } from '../lib/markStore.js'
import { useAppStore } from '../store/useAppStore.js'

/*
 * Libro di crociera: date, titolo, introduzione, foto, e l'anteprima da cui si
 * crea il PDF. Il libro non si salva: si rifà ogni volta da diario e foto, così
 * si arricchisce quando si vuole.
 */

const btn = 'flex flex-1 items-center justify-center gap-1.5 border py-3 text-[calc(11px*var(--fs))] font-bold tracking-[0.12em] active:opacity-70 disabled:opacity-40'

function DateField({ label, value, min, max, onChange }) {
  return (
    <label className="block min-w-0">
      <span className="label block pb-0.5">{label}</span>
      <input type="date" value={value} min={min} max={max} onChange={(e) => e.target.value && onChange(e.target.value)} className="w-full border border-line bg-panel px-2 py-2 text-[16px] text-paper focus:border-phos focus:outline-none" />
    </label>
  )
}

function Preview({ cruise, track, onClose }) {
  const marks = useAppStore((s) => s.marks)
  const boatName = useAppStore((s) => s.boat.vesselName)
  const boatPhoto = useAppStore((s) => s.boat.coverPhoto)
  const [book, setBook] = useState(null)
  const [error, setError] = useState(null)
  const [page, setPage] = useState(0)
  const [drawing, setDrawing] = useState(true)
  const [making, setMaking] = useState(null) // { n, of }
  const [pdf, setPdf] = useState(null)
  const [noCoast, setNoCoast] = useState(false)
  const canvasRef = useRef(null)
  const alive = useRef(true)
  const turn = useRef(Promise.resolve())

  useEffect(() => {
    alive.current = true
    planBook(cruise, track.saved, { marks, boatName, boatPhoto })
      .then((b) => alive.current && setBook(b))
      .catch((e) => alive.current && setError(e.message))
    return () => {
      alive.current = false
    }
    // Il libro si prepara una volta, all'apertura
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Una pagina alla volta, su un foglio a parte: girando non si vede vuoto
  useEffect(() => {
    if (!book) return undefined
    let current = true
    setDrawing(true)
    turn.current = turn.current.then(async () => {
      if (!current || !alive.current) return
      const sheet = document.createElement('canvas')
      const px = Math.min(1500, Math.round(canvasRef.current.parentElement.clientHeight * 0.707 * (window.devicePixelRatio || 1)))
      try {
        await drawPage(book, page, sheet, Math.max(700, px))
        if (current && book.noCoast) setNoCoast(true)
        const c = canvasRef.current
        if (current && c) {
          c.width = sheet.width
          c.height = sheet.height
          c.getContext('2d').drawImage(sheet, 0, 0)
        }
      } catch {
        if (current) setError('Questa pagina non si è potuta disegnare')
      } finally {
        sheet.width = sheet.height = 0
        if (current) setDrawing(false)
      }
    })
    return () => {
      current = false
    }
  }, [book, page])

  const make = async () => {
    setError(null)
    setMaking({ n: 0, of: book.pages.length })
    try {
      const blob = await bookPdf(book, (n, of) => alive.current && setMaking({ n, of }), () => !alive.current)
      if (blob && alive.current) setPdf(blob)
    } catch (e) {
      if (alive.current) setError(e.message || 'PDF non riuscito')
    }
    if (alive.current) setMaking(null)
  }
  const go = (d) => setPage((p) => Math.max(0, Math.min(book.pages.length - 1, p + d)))
  const top = 'touch flex items-center gap-1.5 rounded-md border px-4 py-2.5 text-xs font-bold tracking-widest'
  // Fuori dal pannello, che altrimenti la terrebbe dentro; colori fissi: lo
  // sfondo è scuro anche col tema giorno
  return createPortal(
    <div className="fixed inset-0 z-[3000] flex flex-col bg-[#2a3238] text-white">
      <div className="flex flex-none items-center gap-3 p-3">
        {pdf ? (
          <button type="button" onClick={() => shareFile(`${book.name.replace(/[\\/:*?"<>|]+/g, ' ').trim()}.pdf`, pdf, 'application/pdf')} className={`${top} border-[#5ee6c8] bg-[#5ee6c8] text-[#0a1620]`}>
            <Share size={15} /> SALVA O CONDIVIDI IL PDF ({Math.max(0.1, pdf.size / 1e6).toFixed(1).replace('.', ',')} MB)
          </button>
        ) : (
          <button type="button" disabled={!book || !!making} onClick={make} className={`${top} border-[#5ee6c8] bg-[#5ee6c8]/20 text-[#5ee6c8] disabled:opacity-60`}>
            <BookOpen size={15} /> {making ? `PREPARO… ${making.n} DI ${making.of}` : 'CREA IL PDF'}
          </button>
        )}
        {(error || noCoast) && <span className="min-w-0 text-xs font-semibold text-[#f5a623]">{error || 'La costa non è arrivata: rifai il libro quando c’è rete'}</span>}
        <button type="button" aria-label="Chiudi l'anteprima" onClick={onClose} className="touch ml-auto flex h-10 w-10 flex-none items-center justify-center">
          <X size={24} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <canvas ref={canvasRef} width="0" height="0" aria-label={`Pagina ${page + 1}`} className={`absolute inset-0 m-auto max-h-full max-w-full shadow-2xl transition-opacity ${drawing ? 'opacity-50' : ''}`} />
        {book && (
          <>
            <button type="button" aria-label="Pagina indietro" disabled={page === 0} onClick={() => go(-1)} className="absolute inset-y-0 left-0 flex w-1/4 items-center justify-start pl-3 disabled:opacity-20">
              <ChevronLeft size={34} />
            </button>
            <button type="button" aria-label="Pagina avanti" disabled={page === book.pages.length - 1} onClick={() => go(1)} className="absolute inset-y-0 right-0 flex w-1/4 items-center justify-end pr-3 disabled:opacity-20">
              <ChevronRight size={34} />
            </button>
          </>
        )}
      </div>
      <div className="flex-none py-2.5 text-center text-xs tabular-nums text-white/70">{book ? `${page + 1} di ${book.pages.length}${drawing ? ' · disegno…' : ''}` : error ? '' : 'Preparo il libro…'}</div>
    </div>,
    document.body
  )
}

// La foto della barca: in copertina di ogni libro, se per la crociera non se ne sceglie un'altra
function BoatCover({ chosen }) {
  const id = useAppStore((s) => s.boat.coverPhoto)
  const setBoat = useAppStore((s) => s.setBoat)
  const fileRef = useRef(null)
  const [url, setUrl] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    let made = null
    setUrl(null)
    if (id)
      photoThumb(id)
        .then((blob) => {
          if (!alive || !blob) return
          made = URL.createObjectURL(blob)
          setUrl(made)
        })
        .catch(() => {})
    return () => {
      alive = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [id])
  const pick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    try {
      // Più grande delle altre: riempie tutta la pagina
      const p = await addDiaryPhoto(file, {}, 2600)
      const old = useAppStore.getState().boat.coverPhoto
      setBoat({ coverPhoto: p.id })
      if (old) deletePhotos([old]).catch(() => {})
    } finally {
      setBusy(false)
    }
  }
  return (
    <div>
      <div className="label pb-1">Copertina</div>
      <div className="flex items-center gap-2.5">
        <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className="touch flex h-[84px] w-[60px] flex-none items-center justify-center overflow-hidden border border-line bg-surface text-fog" aria-label="Scegli la foto della barca">
          {url ? <img src={url} alt="Foto della barca" className="h-full w-full object-cover" /> : <Camera size={20} />}
        </button>
        <div className="min-w-0 flex-1 text-[calc(10px*var(--fs))] leading-snug text-fog">
          {chosen
            ? 'Questo libro ha in copertina una foto della crociera: toccala di nuovo, tra le foto, per rimettere la barca.'
            : id
            ? 'La foto della barca va in copertina di ogni libro. Per questa crociera puoi sceglierne un’altra tra le foto.'
            : 'Scegli una foto della barca, verticale se puoi: andrà in copertina di ogni libro.'}
          <div className="flex gap-1.5 pt-1.5">
            <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className="touch border border-phos px-2.5 py-1.5 text-[calc(10px*var(--fs))] font-bold tracking-widest text-phos disabled:opacity-50">
              {busy ? 'SALVO…' : id ? 'CAMBIA FOTO DELLA BARCA' : 'FOTO DELLA BARCA'}
            </button>
            {id && !busy && (
              <button
                type="button"
                onClick={() => {
                  setBoat({ coverPhoto: '' })
                  deletePhotos([id]).catch(() => {})
                }}
                className="touch border border-line px-2.5 py-1.5 text-[calc(10px*var(--fs))] font-bold tracking-widest text-danger"
              >
                TOGLI
              </button>
            )}
          </div>
        </div>
      </div>
      <input ref={fileRef} type="file" accept="image/*" onChange={pick} className="hidden" aria-label="Foto della barca" />
    </div>
  )
}

export default function Cruise({ cruise, track, onTrip }) {
  const saveCruise = useAppStore((s) => s.saveCruise)
  const deleteCruise = useAppStore((s) => s.deleteCruise)
  const setCruiseId = useAppStore((s) => s.setCruiseId)
  const [preview, setPreview] = useState(false)
  const [confirm, setConfirm] = useState(false)
  // Sempre dalla scheda di adesso: un campo si salva da solo dopo una pausa
  const save = (patch) => {
    const now = useAppStore.getState().cruises.find((c) => c.id === cruise.id)
    if (now) saveCruise({ ...now, ...patch })
  }
  const all = cruiseTrips(cruise, track.saved, true)
  const trips = cruiseTrips(cruise, track.saved)
  const tot = cruiseTotals(trips)
  const toggle = (id) => save({ skip: cruise.skip?.includes(id) ? cruise.skip.filter((x) => x !== id) : [...(cruise.skip || []), id] })
  return (
    <div className="space-y-2.5">
      <button type="button" onClick={() => setCruiseId(null)} className="-ml-1 flex items-center py-1.5 text-[calc(11px*var(--fs))] font-bold tracking-widest text-phos">
        <ChevronLeft size={18} /> DIARIO
      </button>
      <div>
        <div className="text-[calc(17px*var(--fs))] font-bold leading-tight text-paper">{cruiseName(cruise)}</div>
        <div className="text-[calc(11px*var(--fs))] text-fog">
          {cruise.title ? `${cruiseDates(cruise)} · ` : ''}
          {trips.length} {trips.length === 1 ? 'navigazione' : 'navigazioni'} · {Math.round(tot.nm)} nm
        </div>
      </div>
      <button type="button" disabled={!trips.length} onClick={() => setPreview(true)} className={`${btn} w-full border-phos bg-phos/10 text-phos`}>
        <BookOpen size={15} /> SFOGLIA IL LIBRO E CREA IL PDF
      </button>
      <Field label="Titolo" value={cruise.title} onSave={(title) => save({ title })} placeholder="Corsica e Sardegna" />
      <div className="grid grid-cols-2 gap-1.5">
        <DateField label="Dal" value={cruise.from} max={cruise.to} onChange={(from) => save({ from, ...(from > cruise.to ? { to: from } : {}) })} />
        <DateField label="Al" value={cruise.to} min={cruise.from} onChange={(to) => save({ to, ...(to < cruise.from ? { from: to } : {}) })} />
      </div>
      <BoatCover chosen={trips.some((t) => t.diary?.photos?.some((p) => p.id === cruise.cover))} />
      <Field label="Introduzione" value={cruise.intro} onSave={(intro) => save({ intro })} multiline placeholder="Chi c'era, da dove siete partiti, che cosa vi aspettavate…" />
      <DiaryPhotos track={track} trips={trips} cover={cruise.cover} onCover={(cover) => save({ cover: cruise.cover === cover ? null : cover })} />
      <div className="text-[calc(10px*var(--fs))] leading-snug text-fog">
        Sceglile tutte insieme: ognuna va alla sua giornata in base all&apos;ora dello scatto. Toccane una per la didascalia o per metterla in copertina.
      </div>
      <div>
        <div className="label pb-1">Giornate</div>
        {!all.length && <div className="text-[calc(11px*var(--fs))] text-fog">In questi giorni non ci sono navigazioni salvate.</div>}
        {all.map((t) => {
          const on = !cruise.skip?.includes(t.id)
          const photos = t.diary?.photos?.length || 0
          return (
            <div key={t.id} className="flex items-stretch border-b border-line">
              <label className="flex w-10 flex-none items-center justify-center">
                <input type="checkbox" checked={on} onChange={() => toggle(t.id)} aria-label={`${tripTitle(t)} nel libro`} className="h-5 w-5 accent-[var(--color-phos)]" />
              </label>
              <button type="button" onClick={() => onTrip(t.id)} className={`flex min-w-0 flex-1 items-center gap-2 py-2.5 text-left active:opacity-70 ${on ? '' : 'opacity-40'}`}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[calc(12px*var(--fs))] font-bold text-paper">{tripTitle(t)}</span>
                  <span className="block text-[calc(10px*var(--fs))] tabular-nums text-fog">
                    {new Date(t.start).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' })} · {photos} foto · {t.diary?.notes ? 'con note' : 'senza note'}
                  </span>
                </span>
                <ChevronRight size={16} className="flex-none text-fog" />
              </button>
            </div>
          )
        })}
        {all.length > 0 && <div className="pt-1 text-[calc(10px*var(--fs))] leading-snug text-fog">Apri una giornata per scrivere il racconto nelle note.</div>}
      </div>
      {confirm ? (
        <button type="button" onClick={() => deleteCruise(cruise.id)} className={`${btn} w-full border-danger bg-danger text-white`}>
          SICURO? ELIMINA IL LIBRO
        </button>
      ) : (
        <button type="button" onClick={() => setConfirm(true)} className={`${btn} w-full border-line text-danger`}>
          <Trash2 size={14} /> ELIMINA IL LIBRO
        </button>
      )}
      {confirm && <div className="text-[calc(10px*var(--fs))] text-fog">Navigazioni e foto restano nel diario.</div>}
      {preview && <Preview cruise={cruise} track={track} onClose={() => setPreview(false)} />}
    </div>
  )
}
