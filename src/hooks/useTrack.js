import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { haversine } from '../lib/geo.js'
import { CURRENT, deleteTrack, getTrack, listTracks, putTrack, updateTrack } from '../lib/trackStore.js'
import { trackStats } from '../lib/trackStats.js'
import { MAX_ACCURACY_M, cleanSegments, screenFix } from '../lib/trackFilter.js'
import { LOG_EVERY_MS } from '../lib/diary.js'
import { addMode, modeTimes } from '../lib/sailMode.js'
import { deletePhotos } from '../lib/markStore.js'
import { STOP_AFTER_MS, lastMoving, onWater, watchDeparture } from '../lib/autoTrack.js'

/*
 * Registro di bordo, come i plotter: registra, metti in pausa, riprendi,
 * ferma e salva la traccia GPS. La traccia in corso si salva in IndexedDB
 * ogni pochi punti (non si perde se l'app si ricarica), le tracce salvate
 * restano in archivio e si possono mostrare sulla carta.
 *
 * Un punto ogni MIN_STEP_M, o ogni MAX_GAP_MS anche da fermi (per la
 * durata), scartando i fix poco precisi e i salti impossibili (trackFilter).
 * Mentre registra tiene lo schermo acceso: su iPad un'app web a schermo
 * spento non riceve il GPS. Sulla carta, nelle statistiche e nel GPX le
 * tracce passano dallo stesso filtro, anche quelle registrate prima.
 *
 * Ogni mezz'ora segna anche vento, onda e corrente del punto (sampleWx, per il
 * diario). Con `auto` parte da sola quando la barca si muove e si chiude dopo
 * mezz'ora ferma (lib/autoTrack.js). `modes`: l'andatura scelta, vela o
 * motore, con l'ora di ogni cambio (lib/sailMode.js); salvando diventa il
 * tempo per andatura del diario, e da lì le ore motore.
 */

const MIN_STEP_M = 10
const MAX_GAP_MS = 120000
const SAVE_EVERY = 10 // punti

const defaultName = (ts) =>
  `Traccia ${new Date(ts).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`

export default function useTrack(geo, { auto = false, sampleWx } = {}) {
  const [status, setStatus] = useState('idle') // 'idle' | 'recording' | 'paused'
  const [current, setCurrent] = useState(null) // { id, name, start, segments }
  const [saved, setSaved] = useState([]) // elenco senza punti
  const [shown, setShown] = useState({}) // id -> traccia completa mostrata sulla carta
  const [wakeLock, setWakeLock] = useState(null) // 'on' | 'unsupported' | null
  const sinceSave = useRef(0)
  const filter = useRef({}) // ultima posizione buona e fix in attesa di conferma
  const currentRef = useRef(null)
  currentRef.current = current
  const departure = useRef({}) // movimento a traccia ferma, per la partenza automatica
  const checking = useRef(false)
  const [lastSavedId, setLastSavedId] = useState(null)

  // Avvio: archivio e traccia rimasta a metà (si riprende da dove era)
  useEffect(() => {
    listTracks().then(setSaved).catch(() => {})
    getTrack(CURRENT)
      .then((t) => {
        if (!t) return
        setCurrent({ id: CURRENT, name: t.name, start: t.start, segments: t.segments, wxLog: t.wxLog || [], modes: t.modes || [], auto: !!t.auto })
        setStatus(t.status === 'recording' ? 'recording' : 'paused')
      })
      .catch(() => {})
  }, [])

  const persist = useCallback((track, st) => {
    if (track) putTrack({ ...track, id: CURRENT, status: st }).catch(() => {})
  }, [])

  // Nuovo punto GPS
  useEffect(() => {
    if (status !== 'recording' || geo.lat == null || !currentRef.current) return
    if (geo.accuracy != null && geo.accuracy > MAX_ACCURACY_M) return
    const ts = geo.ts || Date.now()
    const verdict = screenFix(filter.current, { lat: geo.lat, lon: geo.lon, ts, acc: geo.accuracy })
    if (verdict === 'jump') return
    const track = currentRef.current
    let segments = track.segments
    // Posizione nuova confermata dopo un salto: tratto nuovo, niente linea del salto
    if (verdict === 'reset' && segments[segments.length - 1].length) segments = [...segments, []]
    const seg = segments[segments.length - 1]
    const last = seg[seg.length - 1]
    if (last) {
      const d = haversine(last[0], last[1], geo.lat, geo.lon)
      if (d < MIN_STEP_M && ts - last[2] < MAX_GAP_MS) return
    }
    const point = [
      Math.round(geo.lat * 1e6) / 1e6,
      Math.round(geo.lon * 1e6) / 1e6,
      ts,
      geo.sog != null ? Math.round(geo.sog * 10) / 10 : null,
      geo.accuracy != null ? Math.round(geo.accuracy) : null,
    ]
    const next = { ...track, segments: [...segments.slice(0, -1), [...seg, point]] }
    const wxLog = track.wxLog || []
    if (!wxLog.length || ts - wxLog[wxLog.length - 1].t >= LOG_EVERY_MS) {
      const sample = sampleWx?.(geo.lat, geo.lon, ts)
      if (sample) next.wxLog = [...wxLog, sample]
    }
    setCurrent(next)
    if (++sinceSave.current >= SAVE_EVERY) {
      sinceSave.current = 0
      persist(next, 'recording')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, geo.lat, geo.lon, geo.ts, geo.accuracy, geo.sog, persist])

  // Automatica: parte quando la barca si muove sull'acqua…
  useEffect(() => {
    if (!auto || status !== 'idle' || geo.lat == null || checking.current) return
    if (geo.accuracy != null && geo.accuracy > MAX_ACCURACY_M) return
    const points = watchDeparture(departure.current, { lat: geo.lat, lon: geo.lon, ts: geo.ts || Date.now(), sog: geo.sog, acc: geo.accuracy })
    if (!points) return
    checking.current = true
    const from = points[0]
    const now = points[points.length - 1]
    Promise.all([onWater(from.lat, from.lon), onWater(now.lat, now.lon)])
      .then(([a, b]) => {
        // Costa illeggibile (senza rete, zona mai vista): si registra, meglio una in più
        const wet = b !== false && (a !== false || b === true)
        if (wet && !currentRef.current) begin(points, true)
        else departure.current.buffer = []
      })
      .finally(() => {
        checking.current = false
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, status, geo.lat, geo.lon, geo.ts, geo.sog])

  // …e si chiude dopo mezz'ora ferma, all'ora dell'ultimo movimento
  useEffect(() => {
    const track = currentRef.current
    if (status !== 'recording' || !track?.auto || geo.lat == null) return
    const last = lastMoving(track.segments)
    if (last && (geo.ts || Date.now()) - last >= STOP_AFTER_MS && !(geo.sog >= 0.8)) stopAndSave(last)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, geo.ts, geo.sog])

  // Schermo sempre acceso mentre registra (Screen Wake Lock)
  useEffect(() => {
    if (status !== 'recording') return undefined
    if (!('wakeLock' in navigator)) {
      setWakeLock('unsupported')
      return undefined
    }
    let lock = null
    let alive = true
    const acquire = () =>
      navigator.wakeLock
        .request('screen')
        .then((l) => {
          if (!alive) return l.release()
          lock = l
          setWakeLock('on')
          return undefined
        })
        .catch(() => setWakeLock('unsupported'))
    acquire()
    // Il blocco cade quando la pagina va in secondo piano: si riprende al ritorno
    const onVisible = () => {
      if (document.visibilityState === 'visible') acquire()
      else persist(currentRef.current, 'recording')
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisible)
      lock?.release().catch(() => {})
      setWakeLock(null)
    }
  }, [status, persist])

  // points: fix già raccolti prima di partire (partenza automatica)
  const begin = (points = [], byItself = false) => {
    const now = points[0]?.ts ?? Date.now()
    const segment = points.map((p) => [Math.round(p.lat * 1e6) / 1e6, Math.round(p.lon * 1e6) / 1e6, p.ts, p.sog != null ? Math.round(p.sog * 10) / 10 : null, p.acc != null ? Math.round(p.acc) : null])
    const track = { id: CURRENT, name: defaultName(now), start: now, segments: [segment], wxLog: [], modes: [], auto: byItself }
    filter.current = {}
    departure.current = { buffer: [], armed: false }
    currentRef.current = track
    setCurrent(track)
    setStatus('recording')
    persist(track, 'recording')
  }
  const start = () => begin()

  const pause = () => {
    setStatus('paused')
    persist(currentRef.current, 'paused')
  }

  // Andatura: vela, vela + motore, motore; si può cambiare quando serve
  const setMode = (m) => {
    const track = currentRef.current
    if (!track) return
    const modes = addMode(track.modes, m)
    if (modes === track.modes) return
    const next = { ...track, modes }
    currentRef.current = next
    setCurrent(next)
    persist(next, status === 'idle' ? 'paused' : status)
  }

  // Ripresa: nuovo tratto, la linea non unisce i punti prima e dopo la pausa
  const resume = () => {
    const track = currentRef.current
    const next = { ...track, segments: [...track.segments.filter((s) => s.length), []] }
    filter.current = {}
    setCurrent(next)
    setStatus('recording')
    persist(next, 'recording')
  }

  // endMs: ora di arrivo se la traccia si chiude da sola (la sosta dopo si toglie)
  const stopAndSave = async (endMs) => {
    const track = currentRef.current
    setStatus('idle')
    setCurrent(null)
    departure.current = { buffer: [], armed: false }
    const end = Number.isFinite(endMs) ? endMs : Date.now()
    const segments = track.segments.map((s) => s.filter((p) => p[2] <= end)).filter((s) => s.length)
    if (segments.flat().length >= 2) {
      // La prima scelta vale sempre, anche se fatta durante la sosta finale
      const modes = (track.modes || []).filter((x, i) => i === 0 || x.t <= end)
      const diary = modes.length ? { modes, modeMs: modeTimes(modes, segments, end) } : {}
      const done = { id: `t${track.start}`, name: track.name, start: track.start, end, segments, wxLog: (track.wxLog || []).filter((w) => w.t <= end), stats: trackStats(cleanSegments(segments), track.start, end), diary }
      await putTrack(done)
        .then(() => setLastSavedId(done.id))
        .catch(() => {})
    }
    await deleteTrack(CURRENT).catch(() => {})
    setSaved(await listTracks().catch(() => []))
  }

  const discard = async () => {
    departure.current = { buffer: [], armed: false }
    setStatus('idle')
    setCurrent(null)
    await deleteTrack(CURRENT).catch(() => {})
  }

  // Dopo un'importazione: l'elenco si rilegge dall'archivio
  const reload = async () => setSaved(await listTracks().catch(() => []))

  const remove = async (id) => {
    const photos = (saved.find((t) => t.id === id)?.diary?.photos || []).map((p) => p.id)
    if (photos.length) await deletePhotos(photos).catch(() => {})
    await deleteTrack(id).catch(() => {})
    setShown(({ [id]: _, ...rest }) => rest)
    setSaved(await listTracks().catch(() => []))
  }

  // Diario: campi aggiunti o cambiati (o una funzione dal diario di adesso, per
  // aggiungere foto una dopo l'altra); la traccia mostrata sulla carta segue
  const updateDiary = async (id, patch) => {
    const next = await updateTrack(id, (t) => ({ ...t, diary: { ...t.diary, ...(typeof patch === 'function' ? patch(t.diary || {}) : patch) } }))
    if (!next) return
    const { segments: _, ...rest } = next
    setSaved((list) => list.map((t) => (t.id === id ? rest : t)))
    setShown((s) => (s[id] ? { ...s, [id]: { ...s[id], diary: next.diary } } : s))
  }

  const toggleShown = async (id) => {
    if (shown[id]) {
      setShown(({ [id]: _, ...rest }) => rest)
      return
    }
    const t = await getTrack(id)
    if (t) setShown((s) => ({ ...s, [id]: { ...t, segments: cleanSegments(t.segments) } }))
  }

  // Solo questa sulla carta; ritorna la traccia, per inquadrarla
  const showOnly = async (id) => {
    const t = await getFull(id)
    if (t) setShown({ [id]: t })
    return t
  }

  // Il GPX esce pulito, come la traccia sulla carta
  const getFull = async (id) => {
    const t = await getTrack(id)
    return t && { ...t, segments: cleanSegments(t.segments) }
  }

  // Sulla carta e nei numeri la traccia in corso passa dal filtro (anche i punti di prima)
  const clean = useMemo(() => (current ? { ...current, segments: cleanSegments(current.segments) } : null), [current])
  const stats = useMemo(() => (clean ? trackStats(clean.segments, clean.start) : null), [clean])

  return {
    status,
    current: clean,
    stats,
    wakeLock,
    saved,
    shown: Object.values(shown),
    shownIds: shown,
    start,
    pause,
    resume,
    setMode,
    stopAndSave,
    discard,
    remove,
    updateDiary,
    reload,
    toggleShown,
    showOnly,
    lastSavedId,
    getFull,
  }
}
