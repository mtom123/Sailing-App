import { useEffect, useRef, useState } from 'react'
import { cacheKeys, gribGet, gribSet, gribEvict } from '../lib/cache.js'
import { meteoBlocked, noteMeteoStatus } from '../lib/meteoLimit.js'

/**
 * GRIB-like local field: campiona una griglia densa di punti
 * per un bbox, con dati orari (forecast_days=3).
 *
 * Include:
 * - Vento (speed, dir, gust) da Open-Meteo Forecast
 * - Corrente marina (velocity, direction) da Open-Meteo Marine
 *
 * Open-Meteo accetta max 50 coordinate per chiamata → griglia 7x7 = 49 punti.
 * Cache IndexedDB: sopravvive a refresh pagina, TTL 6 ore.
 */

const GRID_SIZE = 7
const REFRESH_MS = 30 * 60 * 1000

/*
 * Con `snap` (la griglia della carta) l'area si aggancia a una maglia fissa,
 * allargata verso l'esterno: zoomando o spostandosi dentro la stessa maglia la
 * chiave non cambia e la griglia già scaricata si riusa. Prima ogni spostamento
 * di 0,1° ne chiedeva una nuova, e 49 punti per vento e 49 per mare valgono
 * quasi 100 chiamate del limite orario di Open-Meteo.
 */
function snapStep(bounds) {
  const span = Math.max(bounds.north - bounds.south, bounds.east - bounds.west)
  return span <= 1 ? 0.5 : span <= 2 ? 1 : span <= 4 ? 2 : 4
}
function snapBounds(bounds) {
  const st = snapStep(bounds)
  return {
    south: Math.floor(bounds.south / st) * st,
    west: Math.floor(bounds.west / st) * st,
    north: Math.ceil(bounds.north / st) * st,
    east: Math.ceil(bounds.east / st) * st,
  }
}

// Senza risposta da Open-Meteo: la griglia salvata più recente che copre il centro
async function cachedCovering(lat, lon) {
  const keys = (await cacheKeys('grib').catch(() => [])) || []
  let best = null
  for (const k of keys) {
    const [s, w, n, e] = String(k).split(',').map(Number)
    if (!(lat >= s && lat <= n && lon >= w && lon <= e)) continue
    const v = await gribGet(k)
    if (v && (!best || v.updatedAt > best.updatedAt)) best = v
  }
  return best
}

export default function useGrib(rawBounds, enabled, { snap = false } = {}) {
  const bounds = snap && rawBounds ? snapBounds(rawBounds) : rawBounds
  const [grib, setGrib] = useState(null)
  const [currentField, setCurrentField] = useState(null)
  const [loading, setLoading] = useState(false)
  const [settledKey, setSettledKey] = useState(null) // ultima area per cui si è finito di provare
  const abortRef = useRef(null)

  const key =
    enabled && bounds
      ? [
          bounds.south.toFixed(1),
          bounds.west.toFixed(1),
          bounds.north.toFixed(1),
          bounds.east.toFixed(1),
        ].join(',')
      : null

  useEffect(() => {
    if (!key) {
      setGrib(null)
      setCurrentField(null)
      return undefined
    }
    const [south, west, north, east] = key.split(',').map(Number)

    const showFallback = async (controller) => {
      const v = await cachedCovering((south + north) / 2, (west + east) / 2)
      if (!v || controller.signal.aborted) return
      setGrib({ grid: v.grid, bounds: v.bounds, updatedAt: v.updatedAt })
      setCurrentField({
        grid: v.grid.map((g) => ({ lat: g.lat, lon: g.lon, times: g.times, currSpeed: g.currSpeed, currDir: g.currDir })),
        bounds: v.bounds,
      })
    }

    async function load() {
      // Try cache first (instant)
      const cached = await gribGet(key)
      if (cached && !abortRef.current?.signal?.aborted) {
        setGrib({
          grid: cached.grid,
          bounds: cached.bounds,
          updatedAt: cached.updatedAt,
        })
        setCurrentField({
          grid: cached.grid.map((g) => ({
            lat: g.lat, lon: g.lon, times: g.times,
            currSpeed: g.currSpeed, currDir: g.currDir,
          })),
          bounds: cached.bounds,
        })
        // If cache is fresh (< 30 min), skip network fetch
        if (Date.now() - cached.updatedAt < REFRESH_MS) {
          setLoading(false)
          setSettledKey(key)
          return
        }
      }

      if (abortRef.current) abortRef.current.abort()
      const controller = new AbortController()
      abortRef.current = controller

      // Limite orario superato da poco: niente richieste, la griglia salvata
      if (meteoBlocked()) {
        if (!cached) await showFallback(controller)
        setSettledKey(key)
        return
      }
      setLoading(true)

      const points = []
      for (let r = 0; r < GRID_SIZE; r++) {
        for (let c = 0; c < GRID_SIZE; c++) {
          const lat = south + ((r + 0.5) / GRID_SIZE) * (north - south)
          const lon = west + ((c + 0.5) / GRID_SIZE) * (east - west)
          points.push({ lat, lon })
        }
      }

      const lats = points.map((p) => p.lat.toFixed(3)).join(',')
      const lons = points.map((p) => p.lon.toFixed(3)).join(',')

      const windParams = new URLSearchParams({
        latitude: lats,
        longitude: lons,
        hourly: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m',
        wind_speed_unit: 'kn',
        forecast_days: '3',
        timezone: 'UTC',
      })
      const marineParams = new URLSearchParams({
        latitude: lats,
        longitude: lons,
        hourly: 'wave_height,wave_direction,wave_period,ocean_current_velocity,ocean_current_direction,sea_surface_temperature',
        forecast_days: '3',
        timezone: 'UTC',
      })

      try {
        const [windRes, marineRes] = await Promise.allSettled([
          fetch(`https://api.open-meteo.com/v1/forecast?${windParams}`, {
            signal: controller.signal,
          }).then((r) => (noteMeteoStatus(r.status), r.ok ? r.json() : Promise.reject(new Error(r.status)))),
          fetch(`https://marine-api.open-meteo.com/v1/marine?${marineParams}`, {
            signal: controller.signal,
          }).then((r) => (noteMeteoStatus(r.status), r.ok ? r.json() : Promise.reject(new Error(r.status)))),
        ])

        if (controller.signal.aborted) return

        const windData = windRes.status === 'fulfilled' ? windRes.value : null
        const marineData = marineRes.status === 'fulfilled' ? marineRes.value : null
        if (!windData) {
          if (!cached) await showFallback(controller)
          return
        }

        const windList = Array.isArray(windData) ? windData : [windData]
        const marineList = marineData ? (Array.isArray(marineData) ? marineData : [marineData]) : []

        const grid = windList.map((d, i) => {
          const m = marineList[i]
          const times = d?.hourly?.time?.map((t) => `${t}Z`) || []
          return {
            lat: points[i]?.lat,
            lon: points[i]?.lon,
            times,
            wind: d?.hourly?.wind_speed_10m || [],
            windDir: d?.hourly?.wind_direction_10m || [],
            gust: d?.hourly?.wind_gusts_10m || [],
            wave: m?.hourly?.wave_height || null,
            waveDir: m?.hourly?.wave_direction || null,
            wavePeriod: m?.hourly?.wave_period || null,
            seaTemp: m?.hourly?.sea_surface_temperature || null,
            // Convert ocean current from km/h to knots (1 km/h = 0.539956 kn)
            currSpeed: m?.hourly?.ocean_current_velocity?.map((v) => (v != null ? v * 0.539956 : null)) || null,
            currDir: m?.hourly?.ocean_current_direction || null,
          }
        })

        if (!controller.signal.aborted) {
          setGrib({
            grid,
            bounds: { south, west, north, east },
            updatedAt: Date.now(),
          })
          setCurrentField({
            grid: grid.map((g) => ({
              lat: g.lat,
              lon: g.lon,
              times: g.times,
              currSpeed: g.currSpeed,
              currDir: g.currDir,
            })),
            bounds: { south, west, north, east },
          })
          // Persist to IndexedDB (async, fire-and-forget)
          gribSet(key, grid, { south, west, north, east }).then(() => gribEvict(10))
        }
      } catch (e) {
        // mantieni ultimo
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
          setSettledKey(key)
        }
      }
    }

    const debounce = setTimeout(load, 600)
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      clearTimeout(debounce)
      clearInterval(timer)
      if (abortRef.current) abortRef.current.abort()
    }
  }, [key])

  // Cambiata l'area, grib resta quello vecchio finché non arriva il nuovo
  const b = grib?.bounds
  const current = !!b && [b.south.toFixed(1), b.west.toFixed(1), b.north.toFixed(1), b.east.toFixed(1)].join(',') === key
  return enabled ? { grib, currentField, loading, current, settled: settledKey === key } : null
}
