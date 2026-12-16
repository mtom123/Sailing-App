import { useEffect, useMemo, useState } from 'react'
import { nearestPort } from '../lib/tide.js'
import { meteoBlocked, noteMeteoStatus } from '../lib/meteoLimit.js'

/*
 * Previsione del livello del mare al porto di riferimento più vicino al punto
 * (una chiamata, ogni ora). Si chiede proprio al porto: l'altezza zero del
 * modello cambia da punto a punto, e la media del porto è in tideData.js.
 * Le ultime restano salvate, una per porto (il pannello e il tocco lungo
 * possono guardarne due diversi); senza, la marea si calcola lo stesso
 * (lib/tide.js).
 */

const KEY = 'timone.seaLevels'
const MAX_PORTS = 6
const REFRESH_MS = 60 * 60 * 1000
const RETRY_MS = 5 * 60 * 1000

function readAll() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {}
  } catch {
    return {}
  }
}
function save(value) {
  const all = Object.values({ ...readAll(), [value.id]: value }).sort((a, b) => b.at - a.at).slice(0, MAX_PORTS)
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(all.map((v) => [v.id, v]))))
  } catch {
    // spazio pieno: si ricalcola
  }
}

export default function useTide(lat, lon, enabled) {
  const port = useMemo(() => (lat != null && lon != null ? nearestPort(lat, lon) : null), [lat, lon])
  const id = port?.name ?? null
  const [levels, setLevels] = useState(null) // { id, at, series: [{ t, v }] }

  useEffect(() => {
    if (!enabled || !id) return undefined
    const saved = readAll()[id] || null
    setLevels(saved)
    let alive = true
    let timer = null
    const load = async () => {
      let next = RETRY_MS
      try {
        if (!meteoBlocked()) {
          const q = new URLSearchParams({
            latitude: port.lat,
            longitude: port.lon,
            hourly: 'sea_level_height_msl',
            past_days: '1',
            forecast_days: '4',
            timeformat: 'unixtime',
          })
          const r = await fetch(`https://marine-api.open-meteo.com/v1/marine?${q}`)
          noteMeteoStatus(r.status)
          if (r.ok) {
            const h = (await r.json())?.hourly
            const series = (h?.time || [])
              .map((s, i) => ({ t: s * 1000, v: h.sea_level_height_msl[i] }))
              .filter((x) => Number.isFinite(x.v))
              .map((x) => ({ t: x.t, v: Math.round((x.v - port.mean) * 1000) / 10 }))
            if (alive && series.length > 24) {
              const value = { id, at: Date.now(), series }
              setLevels(value)
              next = REFRESH_MS
              save(value)
            }
          }
        }
      } catch {
        // senza rete: l'ultima salvata o il calcolo
      }
      if (alive) timer = setTimeout(load, next)
    }
    const age = saved ? Date.now() - saved.at : Infinity
    timer = setTimeout(load, age < REFRESH_MS ? REFRESH_MS - age : 500)
    return () => {
      alive = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, enabled])

  return useMemo(() => (port ? { port, levels: levels?.id === id ? levels.series : null } : null), [port, levels, id])
}
