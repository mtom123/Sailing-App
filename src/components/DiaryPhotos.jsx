import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Camera, Trash2, X } from 'lucide-react'
import { addDiaryPhoto, photoSource, photoThumb } from '../lib/markPhotos.js'
import { deletePhotos, getPhoto } from '../lib/markStore.js'
import { photoInfo } from '../lib/photoInfo.js'
import { sortPhotos, tripForPhoto } from '../lib/cruise.js'
import { tripTitle } from '../lib/diary.js'

/*
 * Foto del diario. Nella pagina di una navigazione (`fixed`) vanno tutte lì;
 * nella crociera ognuna va alla sua giornata, dall'ora dello scatto. Toccando
 * una foto si scrive la didascalia, si sposta o si sceglie come copertina.
 */

function Thumb({ photo, cover, onOpen }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    let alive = true
    let made = null
    photoThumb(photo.id)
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
  }, [photo.id])
  return (
    <button type="button" title={photo.caption || 'Apri la foto'} onClick={onOpen} className={`touch relative block aspect-square overflow-hidden border bg-surface ${cover ? 'border-2 border-phos' : 'border-line'}`}>
      {url && <img src={url} alt={photo.caption || 'Foto del diario'} className="h-full w-full object-cover" />}
      {photo.caption && <span className="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1 text-left text-[calc(8px*var(--fs))] text-white">{photo.caption}</span>}
      {cover && (
        <span className="absolute right-0.5 top-0.5 rounded-sm bg-phos p-0.5 text-abyss">
          <BookOpen size={11} />
        </span>
      )}
    </button>
  )
}

function Viewer({ photo, trip, trips, isCover, onCover, onCaption, onMove, onRemove, onClose }) {
  const [url, setUrl] = useState(null)
  const [text, setText] = useState(photo.caption || '')
  const [sure, setSure] = useState(false)
  useEffect(() => {
    let alive = true
    let made = null
    getPhoto(photo.id)
      .then((p) => {
        if (!alive || !p) return
        made = URL.createObjectURL(p.blob)
        setUrl(made)
      })
      .catch(() => {})
    return () => {
      alive = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [photo.id])
  const keep = () => text.trim() !== (photo.caption || '') && onCaption(text.trim())
  const close = () => {
    keep()
    onClose()
  }
  const small = 'touch flex flex-none items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-semibold'
  // Fuori dal pannello, che altrimenti la terrebbe dentro; colori fissi (tema giorno)
  return createPortal(
    <div className="fixed inset-0 z-[3000] flex flex-col bg-black/95 text-white">
      <div className="flex flex-none items-center gap-2 p-3">
        <button type="button" onClick={() => (sure ? onRemove() : setSure(true))} className={`${small} border-[#ff5252] ${sure ? 'bg-[#ff5252] text-white' : 'text-[#ff5252]'}`}>
          <Trash2 size={14} /> {sure ? 'SICURO? TOGLI' : 'TOGLI'}
        </button>
        {onCover && (
          <button type="button" onClick={onCover} className={`${small} ${isCover ? 'border-[#5ee6c8] bg-[#5ee6c8] text-[#0a1620]' : 'border-white/50'}`}>
            <BookOpen size={14} /> {isCover ? 'È LA COPERTINA' : 'COPERTINA'}
          </button>
        )}
        <span className="min-w-0 flex-1 truncate text-right text-xs text-white/70">{photo.at ? new Date(photo.at).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'senza data'}</span>
        <button type="button" aria-label="Chiudi la foto" onClick={close} className="touch flex h-10 w-10 flex-none items-center justify-center">
          <X size={22} />
        </button>
      </div>
      {/* La didascalia sta sopra: in basso la coprirebbe la tastiera */}
      <div className="flex flex-none flex-wrap gap-2 px-3 pb-3">
        <input
          type="text"
          aria-label="Didascalia"
          placeholder="Didascalia"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={keep}
          className="min-w-0 flex-[2_1_260px] rounded-md border border-white/40 bg-black px-3 py-2 text-[16px] text-white placeholder:text-white/50 focus:border-[#5ee6c8] focus:outline-none"
        />
        {trips.length > 1 && (
          <select
            aria-label="Giornata della foto"
            value={trip.id}
            onChange={(e) => {
              keep()
              onMove(e.target.value)
            }}
            className="min-w-0 flex-[1_1_200px] rounded-md border border-white/40 bg-black px-2 py-2 text-[16px] text-white"
          >
            {trips.map((t) => (
              <option key={t.id} value={t.id}>
                {new Date(t.start).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })} · {tripTitle(t)}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center pb-3">{url && <img src={url} alt={photo.caption || 'Foto del diario'} className="max-h-full max-w-full object-contain" />}</div>
    </div>,
    document.body
  )
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** trips: le navigazioni (dalla prima). cover, onCover: solo nella crociera */
export default function DiaryPhotos({ track, trips, fixed = false, cover, onCover }) {
  const fileRef = useRef(null)
  const [busy, setBusy] = useState(null) // { n, of }
  const [message, setMessage] = useState(null)
  const [openId, setOpenId] = useState(null)
  const all = trips.flatMap((t) => sortPhotos(t.diary?.photos).map((photo) => ({ photo, trip: t })))
  const open = all.find((x) => x.photo.id === openId)
  const change = (tripId, fn) => track.updateDiary(tripId, (d) => ({ photos: fn(d.photos || []) }))

  const add = async (e) => {
    const files = [...e.target.files]
    e.target.value = ''
    if (!files.length || !trips.length) return
    setMessage(null)
    const had = new Set(all.map((x) => x.photo.src))
    const n = { added: 0, twice: 0, other: 0, undated: 0, failed: 0 }
    const last = trips[trips.length - 1]
    for (const [i, file] of files.entries()) {
      setBusy({ n: i + 1, of: files.length })
      if (had.has(photoSource(file))) {
        n.twice++
        continue
      }
      try {
        const info = await photoInfo(file)
        const trip = fixed ? trips[0] : info.at ? tripForPhoto(info.at, trips) : last
        if (!trip) {
          n.other++
          continue
        }
        const photo = await addDiaryPhoto(file, info)
        await change(trip.id, (list) => [...list, photo])
        had.add(photo.src)
        n.added++
        if (!info.at && !fixed) n.undated++
      } catch {
        n.failed++
      }
    }
    setBusy(null)
    setMessage(
      [
        n.added && plural(n.added, 'foto aggiunta', 'foto aggiunte'),
        n.undated && `${n.undated} senza data di scatto: ${n.undated === 1 ? 'è' : 'sono'} nell'ultima giornata, ${n.undated === 1 ? 'aprendola si sposta' : 'aprendole si spostano'}`,
        n.twice && `${n.twice} c'${n.twice === 1 ? 'era' : 'erano'} già`,
        n.other && `${n.other} di altri giorni, non ${n.other === 1 ? 'aggiunta' : 'aggiunte'}: si ${n.other === 1 ? 'può' : 'possono'} mettere dalla pagina di una giornata`,
        n.failed && `${n.failed} non ${n.failed === 1 ? 'salvata' : 'salvate'}`,
      ]
        .filter(Boolean)
        .join('. ')
    )
  }

  return (
    <div>
      <div className="label pb-1">Foto{all.length ? ` (${all.length})` : ''}</div>
      <div className="grid grid-cols-4 gap-1">
        {all.map(({ photo, trip }) => (
          <Thumb key={`${trip.id} ${photo.id}`} photo={photo} cover={photo.id === cover} onOpen={() => setOpenId(photo.id)} />
        ))}
        <button
          type="button"
          disabled={!!busy || !trips.length}
          onClick={() => fileRef.current?.click()}
          className="touch flex aspect-square flex-col items-center justify-center gap-0.5 border border-phos bg-phos/10 text-[calc(9px*var(--fs))] font-semibold text-phos disabled:opacity-50"
        >
          <Camera size={18} />
          {busy ? `${busy.n} DI ${busy.of}` : 'AGGIUNGI'}
        </button>
      </div>
      <input ref={fileRef} type="file" accept="image/*" multiple onChange={add} className="hidden" aria-label="Foto del diario" />
      {message && <div className="pt-1 text-[calc(10px*var(--fs))] leading-snug text-phos">{message}.</div>}
      {open && (
        <Viewer
          key={open.photo.id}
          photo={open.photo}
          trip={open.trip}
          trips={trips}
          isCover={open.photo.id === cover}
          onCover={onCover && (() => onCover(open.photo.id))}
          onCaption={(caption) => change(open.trip.id, (list) => list.map((p) => (p.id === open.photo.id ? { ...p, caption } : p)))}
          onMove={async (to) => {
            // Prima nella nuova giornata, poi via dall'altra: se si chiude a metà non si perde
            let moved = null
            await change(open.trip.id, (list) => {
              moved = list.find((p) => p.id === open.photo.id)
              return list
            })
            if (!moved) return
            await change(to, (list) => [...list, moved])
            await change(open.trip.id, (list) => list.filter((p) => p.id !== moved.id))
          }}
          onRemove={async () => {
            setOpenId(null)
            await change(open.trip.id, (list) => list.filter((p) => p.id !== open.photo.id))
            deletePhotos([open.photo.id]).catch(() => {})
          }}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  )
}
