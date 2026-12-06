import { useEffect, useMemo, useRef, useState } from 'react'
import { assessBarometer } from '../lib/barometer.js'

/*
 * Barografo: pressione al livello del mare dal modello Open-Meteo (ieri, oggi e
 * due giorni avanti) dove si è, più le letture del barometro di bordo (Signal K)
 * salvate sul dispositivo. L'ultima serie del modello resta salvata: senza rete
 * il grafico c'è ancora, e la parte passata vale come storia.
 */

const REFRESH_MS = 15 * 60 * 1000
const MODEL_KEY = 'timone.baroModel'
const LOG_KEY = 'timone.baroLog'
const LOG_EVERY_MS = 10 * 60 * 1000
const LOG_KEEP_MS = 72 * 3600 * 1000

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null')
  } catch {
    return null
  }
}

function modelUrl(lat, lon) {
  const p = new URLSearchParams({
    latitude: lat.toFixed(2),
    longitude: lon.toFixed(2),
    hourly: 'pressure_msl',
    past_days: '1',
    forecast_days: '3',
    timeformat: 'unixtime',
  })
  return `https://api.open-meteo.com/v1/forecast?${p}`
}

export default function useBarometer(lat, lon, boatHpa) {
  const [model, setModel] = useState(() => readJson(MODEL_KEY)?.series || null)
  const [log, setLog] = useState(() => readJson(LOG_KEY) || [])
  const [tick, setTick] = useState(0)

  // Mezzo grado basta: la pressione cambia su centinaia di km
  const key = lat != null && lon != null ? `${(Math.round(lat * 2) / 2).toFixed(1)},${(Math.round(lon * 2) / 2).toFixed(1)}` : null

  useEffect(() => {
    if (!key) return undefined
    const [kLat, kLon] = key.split(',').map(Number)
    let ctrl = null
    const load = async () => {
      ctrl?.abort()
      ctrl = new AbortController()
      try {
        const r = await fetch(modelUrl(kLat, kLon), { signal: ctrl.signal })
        if (!r.ok) return
        const d = await r.json()
        const t = d?.hourly?.time
        const p = d?.hourly?.pressure_msl
        if (!t || !p) return
        const series = t.map((s, i) => ({ t: s * 1000, p: p[i] })).filter((x) => x.p != null)
        if (series.length < 4) return
        setModel(series)
        try {
          localStorage.setItem(MODEL_KEY, JSON.stringify({ key, at: Date.now(), series }))
        } catch {}
      } catch {}
    }
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      clearInterval(timer)
      ctrl?.abort()
    }
  }, [key])

  // Letture di bordo: una ogni 10 minuti, tre giorni
  const lastLogged = useRef(log.length ? log[log.length - 1][0] : 0)
  useEffect(() => {
    if (boatHpa == null || !(boatHpa > 900 && boatHpa < 1100)) return
    const now = Date.now()
    if (now - lastLogged.current < LOG_EVERY_MS) return
    lastLogged.current = now
    setLog((prev) => {
      const next = [...prev.filter(([t]) => t > now - LOG_KEEP_MS), [now, Math.round(boatHpa * 10) / 10]]
      try {
        localStorage.setItem(LOG_KEY, JSON.stringify(next))
      } catch {}
      return next
    })
  }, [boatHpa])

  // Il calo si ricalcola anche senza dati nuovi: l'ora che passa lo cambia
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 5 * 60 * 1000)
    return () => clearInterval(t)
  }, [])

  const measured = useMemo(() => log.map(([t, p]) => ({ t, p })), [log])
  const assess = useMemo(
    () => (model || measured.length > 1 ? assessBarometer(model, measured) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, measured, tick]
  )
  return { model, measured, assess, boatHpa: boatHpa ?? null }
}
