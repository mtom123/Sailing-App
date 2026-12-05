import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OFFLINE_EVENT, downloadCorridor, offlineInfo, routeCovered } from '../lib/offlinePack.js'

/*
 * Carta offline per la rotta in uso: appena la rotta è pronta (2+ waypoint,
 * fuori dalla modifica) e c'è rete, scarica da sola la fascia attorno ai
 * tratti, una volta per rotta. Se la rotta è già tutta dentro zone scaricate
 * in dettaglio non scarica (stato 'covered'). Si può anche lanciare o
 * annullare a mano.
 */

const AUTO_DELAY_MS = 3000
const PROGRESS_EVERY_MS = 1000 // ogni aggiornamento ridisegna l'app: non uno per tassello

export default function useOfflineRoute(waypoints, { editing }) {
  const points = useMemo(() => waypoints.map((w) => ({ lat: w.lat, lon: w.lon })), [waypoints])
  const key = points.map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(';')
  const [state, setState] = useState(() => ({ status: 'idle', progress: null, info: offlineInfo(points), error: null }))
  const ctrlRef = useRef(null)
  const pointsRef = useRef(points)
  pointsRef.current = points

  const start = useCallback(async () => {
    const pts = pointsRef.current
    if (pts.length < 2) return
    ctrlRef.current?.abort()
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    setState({ status: 'running', progress: { done: 0, total: 0, bytes: 0, failed: 0 }, info: null, error: null })
    let last = 0
    try {
      const info = await downloadCorridor(pts, {
        signal: ctrl.signal,
        onProgress: (progress) => {
          const now = Date.now()
          if (now - last < PROGRESS_EVERY_MS && progress.done < progress.total) return
          last = now
          if (!ctrl.signal.aborted) setState((s) => ({ ...s, progress }))
        },
      })
      if (!ctrl.signal.aborted) setState({ status: 'done', progress: null, info, error: null })
    } catch (err) {
      if (ctrl.signal.aborted) return
      setState({ status: 'error', progress: null, info: null, error: err.message || String(err) })
    }
  }, [])

  const cancel = useCallback(() => {
    ctrlRef.current?.abort()
    setState(idleState())
  }, [])

  // Rotta cambiata (o nuove zone scaricate): si ferma lo scaricamento in
  // corso e si rilegge lo stato; già coperta dalle zone in dettaglio?
  const idleState = () => {
    const pts = pointsRef.current
    const info = offlineInfo(pts)
    return { status: !info && routeCovered(pts) ? 'covered' : 'idle', progress: null, info, error: null }
  }
  useEffect(() => {
    ctrlRef.current?.abort()
    setState(idleState())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  useEffect(() => {
    const onZones = () => setState((s) => (s.status === 'running' ? s : idleState()))
    window.addEventListener(OFFLINE_EVENT, onZones)
    return () => window.removeEventListener(OFFLINE_EVENT, onZones)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Automatico: rotta stabile, online, mai scaricata. Non per la rotta MOB:
  // è un'emergenza, e la stima di deriva la sposta di continuo
  const isMob = waypoints.some((w) => String(w.id).startsWith('mob-'))
  useEffect(() => {
    if (editing || isMob || pointsRef.current.length < 2 || !navigator.onLine || offlineInfo(pointsRef.current)) return undefined
    if (routeCovered(pointsRef.current)) return undefined // già nelle zone scaricate
    const timer = setTimeout(start, AUTO_DELAY_MS)
    return () => clearTimeout(timer)
  }, [key, editing, isMob, start])

  useEffect(() => () => ctrlRef.current?.abort(), [])

  return { ...state, start, cancel, available: points.length >= 2 }
}
