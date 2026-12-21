import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import MapView from './components/v2/MapView.jsx'
import RoutePanel from './components/v2/RoutePanel.jsx'
import WeatherTimeline from './components/v2/WeatherTimeline.jsx'
import AstroPanel from './components/AstroPanel.jsx'
import WindPanel from './components/WindPanel.jsx'
import { windOnBoard } from './lib/windCalc.js'
import { liveSample } from './lib/diary.js'
import ConnectivityIndicator from './components/v2/ConnectivityIndicator.jsx'
import InstrumentPanel from './components/InstrumentPanel.jsx'
import WetMode from './components/WetMode.jsx'
import RacePanel from './components/RacePanel.jsx'
import MarksPanel from './components/MarksPanel.jsx'
import SightingsPanel from './components/SightingsPanel.jsx'
import AnchoragePanel from './components/AnchoragePanel.jsx'
import SettingsSheet from './components/SettingsSheet.jsx'
import EmergencyPanel from './components/DistressPanel.jsx'
import TrackPanel from './components/TrackPanel.jsx'
import { useAppFields, useAppStore } from './store/useAppStore.js'
import { registerCustomPolar } from './routing/polarSolver.js'
import { listCustomPolars } from './lib/polarParser.js'
import { logStep, failStep } from './lib/debugLogger.js'

// Hooks riusabili
import useGeolocation from './hooks/useGeolocation.js'
import useSignalK from './hooks/useSignalK.js'
import { boatGeo, liveDepth, trueWind } from './lib/boatData.js'
import { advanceCourse, racePlan, timerShown } from './lib/race.js'
import { estimateDrift } from './lib/mobDrift.js'
import { windFieldAt } from './lib/gribAt.js'
import useOpenMeteo from './hooks/useOpenMeteo.js'
import useTide from './hooks/useTide.js'
import useBarometer from './hooks/useBarometer.js'
import { alarming, baroReason, levelTitle, pressureAt } from './lib/barometer.js'
import useWindField from './hooks/useWindField.js'
import useAIS from './hooks/useAIS.js'
import useAutopilot from './hooks/useAutopilot.js'
import useTrack from './hooks/useTrack.js'
import useGrib from './hooks/useGrib.js'
import { routeForecastBounds } from './routing/isochroneEngine.js'
import useWeatherRouting from './hooks/useWeatherRouting.js'
import useRouteHazards from './hooks/useRouteHazards.js'
import useCoastBandAt, { useWaypointBands } from './hooks/useCoastBandAt.js'
import useGpsAlerts from './hooks/useGpsAlerts.js'

// Libs
import { ANCHORAGES } from './data/anchorages.js'
import { MARINE_PARKS } from './data/marineParks.js'
import { evaluateAnchorage } from './lib/anchorageSafety.js'
import { fenceStatus } from './lib/geoFence.js'
import { haversine, bearing, formatDeg, cardinal, metersToNm } from './lib/geo.js'
import { armAudio, startAlarm, stopAlarm, warnBeep } from './lib/alarm.js'
import { routeLegs, routeTotalNm, crossTrackError } from './lib/route.js'
import { detourLegRefined } from './lib/routeHazards.js'
import { bandText } from './lib/coastBand.js'
import useOfflineRoute from './hooks/useOfflineRoute.js'
import useRaceRoute from './hooks/useRaceRoute.js'
import useMarks from './hooks/useMarks.js'
import { saveAnchorMark } from './lib/anchorMark.js'
import { useRaceSignals } from './hooks/useRaceTimer.js'
import { ampRuleFor, zoneLetter, zoneSummary } from './lib/ampRules.js'
import { currentMode } from './lib/sailMode.js'

// Adaptive hooks: gli hook leggono dallo store
function useRouteAdapter(geo) {
  const { routeDraft, routeEditing, routeNavigating, activeWaypointIdx, planSpeed, departureOffsetH, savedRoutes, addSavedRoute, deleteSavedRoute, setRouteDraft, setRouteEditing, setRouteNavigating, setActiveWaypointIdx, setPlanSpeed, setDepartureOffsetH, boat, coastBand } = useAppFields('routeDraft', 'routeEditing', 'routeNavigating', 'activeWaypointIdx', 'planSpeed', 'departureOffsetH', 'savedRoutes', 'addSavedRoute', 'deleteSavedRoute', 'setRouteDraft', 'setRouteEditing', 'setRouteNavigating', 'setActiveWaypointIdx', 'setPlanSpeed', 'setDepartureOffsetH', 'boat', 'coastBand')
  const waypoints = routeDraft.waypoints

  // Terra e bassi fondali lungo le tratte (pescaggio + margine), scogli e
  // bassi della Carta TIMONE, e la distanza minima da costa, bassi e scogli
  // (in stagione almeno la fascia balneare dell'ordinanza)
  const minDepth = (boat.draftM ?? 1.9) + (boat.safetyMarginM ?? 1)
  const checkOpts = useMemo(() => ({ clearanceM: boat.clearanceM ?? 100, bandCfg: coastBand }), [boat.clearanceM, coastBand])
  const hazards = useRouteHazards(waypoints, minDepth, checkOpts)
  // Waypoint dentro la fascia dalla costa delle ordinanze balneari
  const bandWaypoints = useWaypointBands(waypoints)

  // Aggira la tratta i → i+1: inserisce i waypoint intermedi trovati.
  // 'ok' già sicura, 'fixed' aggirata, 'none' nessun passaggio, 'error' dati
  // non disponibili. onProgress(testo) durante il calcolo
  const fixLeg = async (i, onProgress, leg = null) => {
    const a = leg?.from ?? waypoints[i]
    const b = leg?.to ?? waypoints[i + 1]
    if (!a || !b) return 'none'
    let points
    const info = {}
    try {
      points = await detourLegRefined(a, b, minDepth, onProgress, { ...checkOpts, info })
    } catch (err) {
      console.warn('Aggiramento non riuscito', err)
      return 'error'
    }
    if (!points) return 'none'
    // passaggio stretto: il margine scelto è stato ridotto per passare
    if (info.marginM != null && info.marginM < (checkOpts.clearanceM || 0)) setNarrowNote(Math.round(info.marginM))
    if (!points.length) return 'ok'
    setRouteDraft((d) => {
      const at = d.waypoints.findIndex((w) => w.id === a.id)
      if (at < 0 || d.waypoints[at + 1]?.id !== b.id) return d // rotta cambiata nel frattempo
      const stamp = Date.now().toString(36)
      const added = points.map(([lat, lon], k) => ({ id: `w${stamp}d${k}`, lat, lon }))
      const wps = [...d.waypoints.slice(0, at + 1), ...added, ...d.waypoints.slice(at + 1)]
      return { ...d, waypoints: wps.map((w, idx) => ({ ...w, name: `WP${idx + 1}` })) }
    })
    return 'fixed'
  }

  // Aggiramento automatico delle tratte tracciate: ogni tratta nuova (un
  // waypoint aggiunto o inserito in modifica rotta) che passa su terra, bassi,
  // scogli, zone vietate o troppo vicino alla costa si aggira da sola, una
  // alla volta, una volta sola, anche dopo FINE: su una rotta lunga il
  // controllo e il calcolo finiscono dopo. Una tratta spostata a mano no (lì
  // decide chi la sposta, e resta l'avviso con AGGIRA); nemmeno le tratte di
  // una rotta già fatta che si riapre, o arrivata da altrove (MOB, meteo)
  const [autoBusy, setAutoBusy] = useState(null)
  const [narrowNote, setNarrowNote] = useState(null) // margine ridotto (m) nell'ultimo aggiramento
  const autoTried = useRef(new Set()) // tratte già viste: non si aggirano più da sole
  const autoDrawn = useRef(new Set()) // tratte tracciate in modifica rotta: da aggirare
  const wasEditing = useRef(false)
  const pairKey = (a, b) => `${a.id}>${b.id}`
  useEffect(() => {
    if (routeEditing && !wasEditing.current) {
      // le tratte che ci sono già quando si entra in modifica restano come sono
      for (let i = 0; i < waypoints.length - 1; i++) autoTried.current.add(pairKey(waypoints[i], waypoints[i + 1]))
    } else if (routeEditing) {
      for (let i = 0; i < waypoints.length - 1; i++) {
        const key = pairKey(waypoints[i], waypoints[i + 1])
        if (!autoTried.current.has(key)) autoDrawn.current.add(key)
      }
    }
    if (!routeEditing && wasEditing.current) setNarrowNote((n) => (autoBusy ? n : null))
    wasEditing.current = routeEditing
    // eslint-disable-next-line react-hooks/exhaustive-deps -- autoBusy: solo per la nota
  }, [routeEditing, waypoints])
  const autoOn = boat.routeAuto ?? true
  useEffect(() => {
    if (!autoOn || autoBusy) return
    for (let i = 0; i < waypoints.length - 1; i++) {
      const leg = hazards.legs[i]
      // il risultato deve essere proprio di questa tratta (il controllo arriva dopo le modifiche)
      if (!leg || !leg.from || leg.from.id !== waypoints[i].id || leg.to.id !== waypoints[i + 1].id) continue
      if (leg.from.lat !== waypoints[i].lat || leg.to.lat !== waypoints[i + 1].lat || leg.from.lon !== waypoints[i].lon || leg.to.lon !== waypoints[i + 1].lon) continue
      const key = pairKey(leg.from, leg.to)
      if (autoTried.current.has(key) || !autoDrawn.current.has(key)) continue
      autoTried.current.add(key) // vista: da qui in poi, se si sposta, decide chi la sposta
      autoDrawn.current.delete(key)
      if (leg.ok || leg.hazards.some((h) => h.endpoint)) continue // waypoint in zona vietata: va spostato a mano
      setAutoBusy('…')
      fixLeg(i, (text) => setAutoBusy(text), leg).finally(() => setAutoBusy(null))
      return
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fixLeg cambia a ogni render
  }, [autoOn, autoBusy, hazards.legs, waypoints, minDepth, checkOpts])

  const legs = useMemo(() => routeLegs(waypoints), [waypoints])
  const totalNm = useMemo(() => routeTotalNm(waypoints), [waypoints])
  const departureMs = Date.now() + departureOffsetH * 3600 * 1000

  const nav = useMemo(() => {
    if (!routeNavigating || waypoints.length < 2 || geo.lat == null) return null
    const idx = Math.min(Math.max(activeWaypointIdx, 1), waypoints.length - 1)
    const prev = waypoints[idx - 1]
    const dest = waypoints[idx]
    const dtw = haversine(geo.lat, geo.lon, dest.lat, dest.lon)
    const btw = bearing(geo.lat, geo.lon, dest.lat, dest.lon)
    // Tratto lungo zero (rotta MOB: partenza e punto coincidono): niente XTE
    const xte = haversine(prev.lat, prev.lon, dest.lat, dest.lon) < 30 ? 0 : crossTrackError({ lat: geo.lat, lon: geo.lon }, prev, dest)
    const speed = geo.sog != null && geo.sog > 1 ? geo.sog : planSpeed
    const remaining =
      dtw + routeLegs(waypoints.slice(idx)).reduce((sum, leg) => sum + leg.dist, 0)
    return {
      idx,
      dest,
      dtwNm: metersToNm(dtw),
      btw,
      xte,
      etaMs: Date.now() + (metersToNm(remaining) / speed) * 3600 * 1000,
      remainingNm: metersToNm(remaining),
      arrived: dtw < 100,
      isLast: idx === waypoints.length - 1,
    }
  }, [routeNavigating, waypoints, activeWaypointIdx, geo.lat, geo.lon, geo.sog, planSpeed])

  // Auto-advance
  useEffect(() => {
    if (nav && nav.arrived && !nav.isLast && activeWaypointIdx === nav.idx) {
      setActiveWaypointIdx(nav.idx + 1)
    }
  }, [nav, activeWaypointIdx, setActiveWaypointIdx])

  return {
    waypoints,
    routeName: routeDraft.name,
    savedRoutes,
    legs,
    totalNm,
    editing: routeEditing,
    setEditing: setRouteEditing,
    navigating: routeNavigating,
    startNav: () => {
      setActiveWaypointIdx(1)
      setRouteNavigating(true)
      setRouteEditing(false)
    },
    stopNav: () => setRouteNavigating(false),
    activeIdx: activeWaypointIdx,
    planSpeed,
    setPlanSpeed,
    departureOffsetH,
    setDepartureOffsetH,
    departureMs,
    addSavedRoute,
    deleteSavedRoute,
    setRouteDraft,
    nav,
    minDepth,
    clearanceM: checkOpts.clearanceM,
    hazards: hazards.legs,
    checkingHazards: hazards.checking,
    fixLeg,
    autoBusy,
    autoOn,
    narrowNote,
    bandWaypoints,
  }
}

export default function App() {
  logStep('App component mounting')
  const phoneGeo = useGeolocation()
  const {
    view,
    leftPanelOpen,
    astroOpen,
    windOpen,
    windHudOn,
    autoTrack,
    activeDrawer,
    setActiveDrawer,
    nightMode,
    settingsOpen,
    setSettingsOpen,
    layers,
    layers: { wind: windLayerOn, ais: aisLayerOn, rain: rainLayerOn },
    aisMode,
    wsUrl,
    signalK,
    aishubUser,
    windAlarm,
    baroAlarm,
    anchorWatch,
    setAnchorWatch,
    anchorRadius,
    alarmMuted,
    setAlarmMuted,
    boat,
    routeDraft,
    activeRouteOption,
    setActiveRouteOption,
    routeOptions: storedRouteOptions,
    setRouteOptions,
    raceCourse,
    setRaceCourse,
    wetOn,
    setWetOn,
    wetAuto,
  } = useAppFields(
    'view',
    'leftPanelOpen',
    'astroOpen',
    'windOpen',
    'windHudOn',
    'autoTrack',
    'activeDrawer',
    'setActiveDrawer',
    'nightMode',
    'settingsOpen',
    'setSettingsOpen',
    'layers',
    'aisMode',
    'wsUrl',
    'signalK',
    'aishubUser',
    'windAlarm',
    'baroAlarm',
    'anchorWatch',
    'setAnchorWatch',
    'anchorRadius',
    'alarmMuted',
    'setAlarmMuted',
    'boat',
    'routeDraft',
    'activeRouteOption',
    'setActiveRouteOption',
    'routeOptions',
    'setRouteOptions',
    'raceCourse',
    'setRaceCourse',
    'wetOn',
    'setWetOn',
    'wetAuto',
  )

  // Strumenti di bordo (Signal K): GPS della barca al posto di quello
  // dell'iPad, se scelto; profondità vera e vento per pannello e carta
  const sk = useSignalK(signalK)
  const geoKey = [phoneGeo.lat, phoneGeo.lon, phoneGeo.sog, phoneGeo.cog, phoneGeo.ts, phoneGeo.error, sk.data.lat, sk.data.lon, sk.data.sog, sk.data.cog, sk.data.posTs, signalK.useGps].join('|')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const geo = useMemo(() => boatGeo(phoneGeo, sk.data, signalK.useGps), [geoKey])
  const depthLive = liveDepth(sk.data, boat)

  // Cursore nascosto (vento, correnti e pioggia spenti): si torna all'ora attuale
  useEffect(() => {
    if (windLayerOn || layers.current || rainLayerOn) return
    const st = useAppStore.getState()
    if (st.isPlaying) st.setIsPlaying(false)
    if (st.timeOffset !== 0) st.setTimeOffset(0)
  }, [windLayerOn, layers.current, rainLayerOn])

  // Wake lock
  useEffect(() => {
    let lock = null
    const acquire = async () => {
      try {
        if ('wakeLock' in navigator) lock = await navigator.wakeLock.request('screen')
      } catch {}
    }
    const onVis = () => document.visibilityState === 'visible' && acquire()
    acquire()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      if (lock) lock.release().catch(() => {})
    }
  }, [])

  // Load custom polars from IndexedDB on app start
  useEffect(() => {
    listCustomPolars().then((polars) => {
      for (const p of polars) {
        try {
          registerCustomPolar(p.key, p.polarData)
        } catch (e) {
          console.warn('Failed to register polar:', p.key, e)
        }
      }
    }).catch(() => {})
  }, [])

  // Data hooks
  const weather = useOpenMeteo(view.center.lat, view.center.lon)
  const tide = useTide(view.center.lat, view.center.lon, leftPanelOpen) // dove guarda la carta, come vento e onda
  // Barografo dove si è (GPS), se no dove guarda la carta
  const baro = useBarometer(geo.lat ?? view.center.lat, geo.lon ?? view.center.lon, sk.data.pressure ?? null)
  const windField = useWindField(view.bounds, windLayerOn)
  const gribData = useGrib(view.bounds, true, { snap: true })
  const grib = gribData?.grib || null
  // Frecce del vento all'ora del cursore del tempo; su "ORA" il vento attuale.
  // A passi di un quarto d'ora, di un'ora intera nel PLAY: qui si ridisegna
  // tutta l'app, e a ogni fotogramma l'iPad non ce la fa
  const offsetQ = useAppStore((s) => (s.isPlaying ? Math.round(s.timeOffset) : Math.round(s.timeOffset * 4) / 4))
  const shownWind = useMemo(
    () =>
      (offsetQ !== 0 || !windField.length) && grib
        ? windFieldAt(grib, Date.now() + offsetQ * 3600 * 1000) || windField
        : windField, // su "ORA" senza vento attuale (limite Open-Meteo): l'ora giusta della previsione
    [offsetQ, grib, windField]
  )
  const currentField = gribData?.currentField || null
  // Dati del weather routing disponibili (pannello Rotta)
  const gribStatus = {
    wind: !!grib,
    windPoints: grib?.grid?.length || 0,
    windHours: grib?.grid?.[0]?.times?.length || 0,
    current: !!(currentField && currentField.grid.some((p) => p.currSpeed)),
    currentPoints: currentField?.grid?.length || 0,
    updatedAt: grib?.updatedAt,
  }
  const { vessels: aisVessels, status: aisOwnStatus } = useAIS({
    mode: aisMode,
    wsUrl,
    aishubUser,
    center: view.center,
    bounds: view.bounds,
  })
  // AIS da Signal K (A027+): stesse navi, dal server di bordo
  const vessels = aisMode === 'signalk' ? sk.vessels : aisVessels
  const aisStatus =
    aisMode === 'signalk'
      ? sk.status.state === 'connected'
        ? { state: 'connected', detail: `Signal K · ${Object.keys(sk.vessels).length} navi` }
        : { state: sk.status.state === 'off' ? 'error' : sk.status.state, detail: sk.status.state === 'off' ? 'Attiva Signal K negli strumenti di bordo' : sk.status.detail }
      : aisOwnStatus

  // Route + routing
  const route = useRouteAdapter(geo)
  // Carta offline lungo la rotta (si scarica da sola con la rete)
  const offline = useOfflineRoute(route.waypoints, { editing: route.editing })
  const autopilot = useAutopilot({ wsUrl, nav: route.nav, waypoints: route.waypoints, geo })
  // Diario: condizioni del punto per la registrazione, dai dati di adesso
  const wxSources = useRef({})
  const sampleWx = useCallback((lat, lon, t) => liveSample(lat, lon, t, wxSources.current), [])
  const track = useTrack(geo, { auto: autoTrack, sampleWx })

  // Weather routing: in navigazione dalla barca, in preparazione dal primo punto
  // (la rotta scelta prende il posto di quella tracciata: deve partire da lì)
  const firstWp = route.waypoints[0]
  const start = firstWp && !(route.navigating && geo.lat != null)
    ? { lat: firstWp.lat, lon: firstWp.lon }
    : geo.lat != null
    ? { lat: geo.lat, lon: geo.lon }
    : null
  const goal = route.waypoints.length >= 2
    ? { lat: route.waypoints[route.waypoints.length - 1].lat, lon: route.waypoints[route.waypoints.length - 1].lon }
    : null
  // Le previsioni della rotta sono quelle dell'area che attraversa, non di ciò
  // che la carta inquadra: con la carta altrove il vento era di un altro mare
  const routeBounds = useMemo(() => routeForecastBounds(start, goal ? [goal] : []), [start?.lat, start?.lon, goal?.lat, goal?.lon])
  const routeGribData = useGrib(routeBounds, !!routeBounds)
  const routeGridOk = !!routeGribData?.current
  const useViewGrib = !routeGridOk && !!routeGribData?.settled // senza rete: l'ultima previsione che c'è
  const { routeOptions, computing, duration } = useWeatherRouting({
    start,
    goal,
    grib: routeGridOk ? routeGribData.grib : useViewGrib ? grib : null,
    currentField: routeGridOk ? routeGribData.currentField : currentField,
    gribKey: routeGridOk ? `${routeBounds.south.toFixed(1)},${routeBounds.west.toFixed(1)},${routeBounds.north.toFixed(1)},${routeBounds.east.toFixed(1)}` : 'carta',
    enabled: route.waypoints.length >= 2,
  })

  // Push to store (so MapView + RoutePanel can read)
  useEffect(() => {
    setRouteOptions(routeOptions)
  }, [routeOptions, setRouteOptions])

  // Dove si è (GPS), se no il centro della carta: sole e luna, ancoraggi
  const refPoint = geo.lat != null ? { lat: geo.lat, lon: geo.lon } : view.center

  // Anchorages with safety
  const refKey = `${refPoint.lat.toFixed(2)},${refPoint.lon.toFixed(2)}`
  const anchorages = useMemo(() => {
    const [rLat, rLon] = refKey.split(',').map(Number)
    return ANCHORAGES.map((a) => ({
      ...a,
      safety: evaluateAnchorage(a, weather.wind),
      distance: haversine(rLat, rLon, a.lat, a.lon),
      bearing: bearing(rLat, rLon, a.lat, a.lon),
    })).sort((x, y) => x.distance - y.distance)
  }, [weather.wind, refKey])

  // Marine parks
  const parks = useMemo(() => {
    return MARINE_PARKS.map((p) => ({
      ...p,
      status: geo.lat != null ? fenceStatus(geo.lat, geo.lon, p.polygon) : null,
    }))
  }, [geo.lat != null ? geo.lat.toFixed(3) : null, geo.lon != null ? geo.lon.toFixed(3) : null])

  // MOB: segna il punto e crea subito la rotta "MOB" con la navigazione
  // attiva verso il punto (direzione, distanza, pilota se collegato).
  // ANNULLA rimette la rotta e la navigazione di prima
  const [mob, setMob] = useState(null)
  const [mobTarget, setMobTarget] = useState('gps') // 'gps' | 'est': lo sceglie solo chi naviga
  const [mobTick, setMobTick] = useState(0)
  const mobPrevRoute = useRef(null)
  const dropMob = () => {
    if (geo.lat == null) return
    armAudio()
    warnBeep()
    const st = useAppStore.getState()
    if (!mob) {
      mobPrevRoute.current = { routeDraft: st.routeDraft, routeNavigating: st.routeNavigating, activeWaypointIdx: st.activeWaypointIdx }
    }
    const t = Date.now()
    setMob({ lat: geo.lat, lon: geo.lon, ts: t })
    setMobTarget('gps')
    useAppStore.setState({
      routeDraft: {
        name: 'MOB – uomo a mare',
        waypoints: [
          { id: `mob-boat-${t}`, lat: geo.lat, lon: geo.lon, name: 'Barca' },
          { id: `mob-${t}`, lat: geo.lat, lon: geo.lon, name: 'MOB' },
        ],
      },
      routeEditing: false,
      routeNavigating: true,
      activeWaypointIdx: 1,
      follow: true,
    })
  }
  const cancelMob = () => {
    setMob(null)
    setMobTarget('gps')
    const prev = mobPrevRoute.current
    mobPrevRoute.current = null
    if (prev) useAppStore.setState(prev)
  }
  // Stima di deriva, ricalcolata ogni 20 secondi. Vento misurato a bordo se
  // c'è (Signal K), altrimenti la previsione
  useEffect(() => {
    if (!mob) return undefined
    const timer = setInterval(() => setMobTick((n) => n + 1), 20000)
    return () => clearInterval(timer)
  }, [mob])
  const boatWind = trueWind(sk.data)
  wxSources.current = { grib, boatWind, pressure: sk.data.pressure ?? pressureAt(baro.model, Date.now()) }
  const liveWindSpeed = boatWind?.twd != null ? Math.round(boatWind.tws) : null
  const liveWindDir = boatWind?.twd != null ? Math.round(boatWind.twd) : null
  // Strumento del vento: la centralina se c'è, altrimenti la previsione nel
  // punto dove si è (la meteo della carta se guarda la stessa zona, per non
  // chiedere due volte la stessa cosa a Open-Meteo) e la corsa dal GPS
  const sameArea = geo.lat != null && geo.lat.toFixed(1) === view.center.lat.toFixed(1) && geo.lon.toFixed(1) === view.center.lon.toFixed(1)
  const windOn = windOpen || windHudOn // aperto, o in piccolo sotto SOG e COG
  const askBoatWeather = windOn && boatWind?.twd == null && geo.lat != null && !sameArea
  const boatWeatherOwn = useOpenMeteo(askBoatWeather ? geo.lat : null, askBoatWeather ? geo.lon : null)
  const boatWeather = sameArea ? weather : boatWeatherOwn
  const windShown = useMemo(() => {
    if (!windOn) return null
    const skApparent = Number.isFinite(sk.data.awa) && Number.isFinite(sk.data.aws) ? { awa: sk.data.awa, aws: sk.data.aws } : null
    const base = { sog: geo.sog, cog: geo.cog, heading: sk.data.hdg ?? sk.data.hdgMag, polarKey: boat.polarProfile }
    if (boatWind?.twd != null) return windOnBoard({ ...base, tws: boatWind.tws, twd: boatWind.twd, skApparent, measured: true })
    const fw = boatWeather.wind
    return fw && geo.lat != null ? windOnBoard({ ...base, tws: fw.speed, twd: fw.dir }) : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windOn, boatWind?.tws, boatWind?.twd, sk.data.awa, sk.data.aws, sk.data.hdg, sk.data.hdgMag, geo.sog, geo.cog, geo.lat, boatWeather.wind, boat.polarProfile])
  const windSource = boatWind?.twd != null ? 'centralina' : 'previsione + GPS'
  useEffect(() => {
    if (geo.lat == null) return
    const course = advanceCourse(raceCourse, geo)
    if (course !== raceCourse) setRaceCourse(course)
  }, [geo, raceCourse, setRaceCourse])
  useRaceSignals(timerShown(raceCourse) ? raceCourse.startAt : null)
  useMarks()
  const raceIdeal = useRaceRoute({
    ...racePlan(raceCourse, geo),
    grib,
    currentField,
    polarKey: boat.polarProfile,
    liveWind: liveWindSpeed != null ? { speed: liveWindSpeed, dir: liveWindDir } : null,
    minDepth: (boat.draftM ?? 1.9) + (boat.safetyMarginM ?? 1),
  })
  const mobEst = useMemo(
    () =>
      mob
        ? estimateDrift(mob, Date.now(), {
            grid: grib?.grid,
            wind: liveWindSpeed != null ? { speed: liveWindSpeed, dir: liveWindDir } : null,
          })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mob, mobTick, grib, liveWindSpeed, liveWindDir]
  )
  const mobShowEst = mobEst && mobEst.minutes >= 1
  const mobGoal = mobTarget === 'est' && mobShowEst ? mobEst : mob
  const mobInfo =
    mob && geo.lat != null
      ? {
          dist: haversine(geo.lat, geo.lon, mobGoal.lat, mobGoal.lon),
          brg: bearing(geo.lat, geo.lon, mobGoal.lat, mobGoal.lon),
        }
      : null
  // La rotta MOB segue la destinazione scelta (e la stima, se è quella)
  const mobGoalLat = mobGoal?.lat
  const mobGoalLon = mobGoal?.lon
  useEffect(() => {
    if (!mob || mobGoalLat == null) return
    const st = useAppStore.getState()
    const wps = st.routeDraft.waypoints
    const dest = wps[wps.length - 1]
    if (!dest || !String(dest.id).startsWith('mob-') || haversine(dest.lat, dest.lon, mobGoalLat, mobGoalLon) < 10) return
    st.setRouteDraft((d) => ({
      ...d,
      waypoints: d.waypoints.map((w, i) => (i === d.waypoints.length - 1 ? { ...w, lat: mobGoalLat, lon: mobGoalLon } : w)),
    }))
  }, [mob, mobGoalLat, mobGoalLon])

  // Wind alarm
  const gustNow = weather.wind?.gust ?? weather.wind?.speed ?? null
  const windAlarmActive = windAlarm.on && gustNow != null && gustNow >= windAlarm.threshold
  useEffect(() => {
    if (windAlarmActive) warnBeep()
  }, [windAlarmActive])

  // Allarme barometro: calo rapido (vento forte) o molto rapido (fortunale), misurato
  // o previsto entro 12 ore. Chiuso a mano, torna solo se il livello peggiora
  const baroLevel = baroAlarm && baro.assess && alarming(baro.assess.level) ? baro.assess.level : null
  const [baroSeen, setBaroSeen] = useState(null)
  const baroAlarmActive = baroLevel && !(baroSeen === 'storm' || baroSeen === baroLevel)
  useEffect(() => {
    if (!baroLevel) setBaroSeen(null)
  }, [baroLevel])
  useEffect(() => {
    if (baroAlarmActive) warnBeep()
  }, [baroAlarmActive, baroLevel])

  // Anchor watch alarm
  const watchDistance =
    anchorWatch && geo.lat != null
      ? haversine(geo.lat, geo.lon, anchorWatch.lat, anchorWatch.lon)
      : null
  const anchorAlarmActive = Boolean(anchorWatch) && watchDistance != null && watchDistance > anchorWatch.radius
  useEffect(() => {
    if (anchorAlarmActive && !alarmMuted) startAlarm()
    else stopAlarm()
    return () => stopAlarm()
  }, [anchorAlarmActive, alarmMuted])

  // Traccia del borneggio: un punto ogni 3 m di spostamento o ogni minuto
  useEffect(() => {
    if (!anchorWatch || geo.lat == null) return
    const st = useAppStore.getState()
    const last = st.anchorTrail[st.anchorTrail.length - 1]
    const now = Date.now()
    if (last && haversine(last[0], last[1], geo.lat, geo.lon) < 3 && now - last[2] < 60000) return
    st.addAnchorTrail([Math.round(geo.lat * 1e6) / 1e6, Math.round(geo.lon * 1e6) / 1e6, now])
  }, [anchorWatch, geo.lat, geo.lon])

  const dropAnchor = () => {
    if (geo.lat == null) return
    armAudio()
    setAlarmMuted(false)
    setAnchorWatch({ lat: geo.lat, lon: geo.lon, radius: anchorRadius })
    saveAnchorMark(geo.lat, geo.lon)
  }
  const raiseAnchor = () => {
    setAnchorWatch(null)
    setAlarmMuted(false)
  }

  const gpsOk = geo.lat != null

  // Tema giorno ad alto contrasto: classe su <html>, cambia le variabili dei colori
  const dayTheme = useAppStore((s) => s.dayTheme)
  useEffect(() => {
    document.documentElement.classList.toggle('theme-day', dayTheme)
  }, [dayTheme])
  const textScale = useAppStore((s) => s.textScale)
  useEffect(() => {
    document.documentElement.style.setProperty('--fs', String(textScale || 1))
  }, [textScale])

  // Dove si è ora (GPS): zone vietate/militari/AMP e fascia dalla costa
  const gpsAlerts = useGpsAlerts(geo)
  // Fascia dalla costa dove si è ancorati (o dove si è ora)
  const anchorBand = useCoastBandAt(anchorWatch?.lat, anchorWatch?.lon)
  const anchorBandText = anchorWatch ? bandText(anchorBand) : gpsAlerts.band
  // Bip all'ingresso in zona vietata, nella fascia o quando ci si ferma dentro
  const gpsAlarmKey = [gpsAlerts.zone?.kind === 'nogo' && gpsAlerts.zone.id, gpsAlerts.band?.warn, gpsAlerts.stoppedInBand].join('|')
  useEffect(() => {
    if (gpsAlerts.zone?.kind === 'nogo' || gpsAlerts.band?.warn || gpsAlerts.stoppedInBand) warnBeep()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo ai cambi di stato
  }, [gpsAlarmKey])

  // Mani bagnate da sole sopra la soglia (vento misurato a bordo, se c'è, o
  // raffica prevista), navigando. Chiuse a mano, non si riaprono finché il vento non
  // scende 5 kn sotto la soglia
  const wetWind = boatWind?.tws ?? gustNow
  const wetDismissed = useRef(false)
  useEffect(() => {
    if (!wetAuto.on || wetWind == null) return
    if (wetWind < wetAuto.threshold - 5) wetDismissed.current = false
    // Solo in navigazione (oltre 2 kn): all'ancora o in porto la carta resta
    else if (wetWind >= wetAuto.threshold && (geo.sog ?? 0) >= 2 && !wetDismissed.current && !useAppStore.getState().wetOn) setWetOn(true)
  }, [wetAuto.on, wetAuto.threshold, wetWind, geo.sog, setWetOn])
  const closeWet = () => {
    wetDismissed.current = true
    setWetOn(false)
  }
  const wetAlarm = mob
    ? null
    : anchorAlarmActive
    ? `⊕ ANCORA SCARROCCIA · ${watchDistance.toFixed(0)} m`
    : windAlarmActive
    ? `RAFFICA ${Math.round(gustNow)} kn`
    : baroAlarmActive
    ? levelTitle(baroLevel)
    : null

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-abyss text-paper" style={{ minHeight: 0 }}>
      {wetOn && (
        <WetMode
          geo={geo}
          depthLive={depthLive}
          boat={boat}
          liveWind={boatWind?.twd != null ? boatWind : null}
          forecastWind={weather.wind}
          nav={route.nav}
          mob={mob}
          alarm={wetAlarm}
          onMob={dropMob}
          onClose={closeWet}
        />
      )}
      {/* LEFT panel (instruments) */}
      {leftPanelOpen && (
        <div className="h-full w-[calc(280px*var(--fs))] min-w-[200px] max-w-[45%] flex-none" style={{ minHeight: 0 }}>
          <InstrumentPanel geo={geo} weather={weather} boatData={sk.data} depthLive={depthLive} baro={baro} tide={tide} />
        </div>
      )}
      {/* LEFT panel (strumento del vento) */}
      {windOpen && !leftPanelOpen && !astroOpen && (
        <div className="h-full w-[calc(300px*var(--fs))] min-w-[220px] max-w-[45%] flex-none" style={{ minHeight: 0 }}>
          <WindPanel wind={windShown} gust={boatWind?.twd != null ? null : boatWeather.wind?.gust ?? null} sourceText={windSource} />
        </div>
      )}
      {/* LEFT panel (sole e luna) */}
      {astroOpen && !leftPanelOpen && (
        <div className="h-full w-[calc(280px*var(--fs))] min-w-[200px] max-w-[45%] flex-none" style={{ minHeight: 0 }}>
          <AstroPanel point={{ lat: refPoint.lat, lon: refPoint.lon, gps: geo.lat != null }} />
        </div>
      )}

      {/* CENTER map */}
      <div className="relative flex min-w-0 min-h-0 flex-1 flex-col">
        <div className="relative flex-1" style={{ minHeight: 0 }}>
          <MapView
            geo={geo}
            weather={weather}
            windField={shownWind}
            currentField={currentField}
            hourly={weather.hourly}
            baro={baro}
            raceRoute={raceIdeal.route}
            vessels={vessels}
            depthLive={depthLive}
            anchorages={anchorages}
            route={route}
            parks={parks}
            trackSegments={track.current?.segments || []}
            windHud={windHudOn && !windOpen ? windShown : undefined}
            trackRec={track.current && track.stats ? { paused: track.status !== 'recording', distanceNm: track.stats.distanceNm, mode: currentMode(track.current.modes), onMode: track.setMode } : null}
            onTrackStart={gpsOk && track.status === 'idle' ? track.start : null}
            // Solo se arriva davvero qualcosa dalla rete: ricontrollare i
            // tasselli già salvati non è uno scaricamento
            offlineDl={offline.status === 'running' && offline.progress?.bytes > 0 && offline.progress?.total ? Math.round((100 * offline.progress.done) / offline.progress.total) : null}
            shownTracks={track.shown}
            mob={mob}
            mobEst={mobShowEst ? { ...mobEst, active: mobTarget === 'est' } : null}
            routeOptions={routeOptions}
            grib={grib}
            onDropMob={dropMob}
          />

          {/* Avvisi sulla posizione GPS: zone vietate, militari, AMP, fascia dalla costa */}
          {!mob && (gpsAlerts.zone || (gpsAlerts.band?.inside && (gpsAlerts.band.warn || gpsAlerts.band.france))) && (
            <div className={`absolute left-1/2 z-[900] flex -translate-x-1/2 flex-col items-center gap-1 ${route.nav && !route.editing ? 'bottom-28' : 'bottom-8'}`}>
              {gpsAlerts.zone && (
                <div
                  className={`glass flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs slide-up ${
                    gpsAlerts.zone.kind === 'nogo' ? 'border-danger/50 text-danger' : 'border-warn/50 text-warn'
                  }`}
                >
                  <b>
                    {{ nogo: '⚠ ZONA VIETATA: ', military: '⚠ ZONA MILITARE: ', protected: 'AREA MARINA PROTETTA: ', restricted: '' }[gpsAlerts.zone.kind]}
                    {gpsAlerts.zone.name}
                  </b>
                  <span className="text-[calc(10px*var(--fs))] opacity-70">
                    {gpsAlerts.zone.user
                      ? 'Zona inserita da te'
                      : gpsAlerts.zone.kind === 'military'
                      ? 'Verifica gli avvisi ai naviganti'
                      : gpsAlerts.zone.source
                      ? 'Ancoraggio vietato: tocca la zona per il testo'
                      : gpsAlerts.zone.kind === 'restricted'
                      ? 'Transito libero'
                      : zoneSummary(ampRuleFor(gpsAlerts.zone.name), zoneLetter(gpsAlerts.zone.name)) || "Tocca l'area per le regole"}
                  </span>
                </div>
              )}
              {gpsAlerts.band?.inside && (gpsAlerts.band.warn || gpsAlerts.band.france) && (
                <div
                  className={`glass rounded-lg px-3 py-1.5 text-xs ${
                    gpsAlerts.band.france
                      ? 'border-warn/50 text-warn'
                      : gpsAlerts.stoppedInBand
                        ? 'alarm-flash border-danger text-danger'
                        : 'border-danger/50 text-danger'
                  }`}
                >
                  <b>
                    {gpsAlerts.band.france
                      ? 'Bande des 300 m: max 5 nodi'
                      : gpsAlerts.stoppedInBand
                        ? '⚠ FERMO NELLA FASCIA COSTIERA: ancoraggio vietato'
                        : '⚠ NELLA FASCIA COSTIERA'}
                  </b>
                  <div className="text-[calc(10px*var(--fs))] opacity-80">{gpsAlerts.band.text}</div>
                </div>
              )}
            </div>
          )}

          {/* Allarme raffica (Impostazioni): in basso al centro, lontano dalla scala */}
          {windAlarmActive && !mob && (
            <div className={`glass-strong absolute left-1/2 z-[900] -translate-x-1/2 rounded-lg border border-warn/60 px-3 py-1.5 text-center text-warn ${route.nav && !route.editing ? 'bottom-28' : 'bottom-3'}`}>
              <div className="text-[calc(12px*var(--fs))] font-bold tracking-wide">⚠ RAFFICHE PREVISTE {Math.round(gustNow)} kn</div>
              <div className="text-[calc(10px*var(--fs))] opacity-80">sopra la soglia di {windAlarm.threshold} kn · allarme in Impostazioni</div>
            </div>
          )}

          {/* Allarme barometro: sopra quello della raffica, se ci sono tutti e due */}
          {baroAlarmActive && !mob && (
            <div
              className={`glass-strong absolute left-1/2 z-[1050] flex w-max max-w-[92%] -translate-x-1/2 items-center gap-3 rounded-lg border-2 px-3 py-1.5 text-center ${
                baroLevel === 'storm' ? 'alarm-flash border-danger text-danger' : 'border-warn/70 text-warn'
              } ${route.nav && !route.editing ? (windAlarmActive ? 'bottom-44' : 'bottom-28') : windAlarmActive ? 'bottom-20' : 'bottom-3'}`}
            >
              <div>
                <div className="text-[calc(12px*var(--fs))] font-bold tracking-wide">⚠ {levelTitle(baroLevel)}</div>
                <div className="text-[calc(10px*var(--fs))] text-paper opacity-90">{baroReason(baro.assess)}</div>
              </div>
              <button
                type="button"
                onClick={() => setBaroSeen(baroLevel)}
                className="touch rounded-md border border-line bg-surface px-3 py-1.5 text-[calc(10px*var(--fs))] tracking-widest text-fog"
              >
                OK
              </button>
            </div>
          )}

          {/* Anchor alarm banner */}
          {anchorAlarmActive && (
            <div className={`alarm-flash glass-strong absolute left-1/2 z-[1100] ${route.nav && !route.editing ? 'bottom-28' : 'bottom-20'} flex -translate-x-1/2 items-center gap-3 rounded-lg border-2 border-danger px-4 py-2 text-center`}>
              <div>
                <div className="text-sm font-bold tracking-widest text-danger">
                  ⊕ ANCORA SCARROCCIA
                </div>
                <div className="text-xs text-paper tabular">
                  {watchDistance.toFixed(0)} m · raggio {anchorRadius} m
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAlarmMuted(true)}
                className="touch rounded-md border border-line bg-surface px-3 py-1.5 text-[calc(10px*var(--fs))] tracking-widest text-fog"
              >
                TACITA
              </button>
              <button
                type="button"
                onClick={raiseAnchor}
                className="touch rounded-md border border-danger bg-danger/20 px-3 py-1.5 text-[calc(10px*var(--fs))] tracking-widest text-danger"
              >
                RECUPERA
              </button>
            </div>
          )}

          {/* MOB banner */}
          {mob && (
            <div className="alarm-flash glass-strong absolute left-1/2 top-3 z-[1100] flex w-max max-w-[calc(100%-150px)] -translate-x-1/2 items-center gap-3 rounded-lg border-2 border-danger px-4 py-2 text-center">
              <div className="min-w-0">
                <div className="whitespace-nowrap text-sm font-bold tracking-[0.2em] text-danger">
                  ⊕ UOMO A MARE
                </div>
                {mobInfo && (
                  <div className="whitespace-nowrap font-mono text-[calc(18px*var(--fs))] font-bold text-paper tabular-nums">
                    {formatDeg(mobInfo.brg)}° {cardinal(mobInfo.brg)} ·{' '}
                    {mobInfo.dist < 1852
                      ? `${mobInfo.dist.toFixed(0)} m`
                      : `${metersToNm(mobInfo.dist).toFixed(2)} nm`}
                  </div>
                )}
                <div className="text-[calc(9px*var(--fs))] text-fog">
                  {mobTarget === 'est' && mobShowEst ? 'rotta verso la STIMA' : 'rotta verso il PUNTO GPS'}
                </div>
                {mobShowEst && (
                  <div className="pt-0.5 text-[calc(10px*var(--fs))] font-semibold text-warn tabular-nums">
                    Stima +{mobEst.minutes} min: deriva {Math.round(mobEst.driftM)} m {cardinal(bearing(mob.lat, mob.lon, mobEst.lat, mobEst.lon))} · raggio {Math.round(mobEst.radiusM)} m
                  </div>
                )}
                {mob && !mobEst && <div className="pt-0.5 text-[calc(10px*var(--fs))] text-fog">Stima di deriva non disponibile: mancano corrente e vento</div>}
              </div>
              <div className="flex flex-none flex-col gap-1.5">
                {mobShowEst && (
                  <button
                    type="button"
                    onClick={() => setMobTarget(mobTarget === 'est' ? 'gps' : 'est')}
                    className="touch whitespace-nowrap rounded-md border border-warn bg-warn/15 px-3 py-1.5 text-[calc(10px*var(--fs))] font-semibold tracking-widest text-warn"
                  >
                    {mobTarget === 'est' ? 'VAI AL PUNTO GPS' : 'VAI ALLA STIMA'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={cancelMob}
                  className="touch rounded-md border border-line bg-surface px-3 py-1.5 text-[calc(10px*var(--fs))] tracking-widest text-fog"
                >
                  ANNULLA
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Cursore del tempo: frecce del vento, correnti e pioggia */}
        {(windLayerOn || layers.current || rainLayerOn) && <WeatherTimeline />}

        {/* RIGHT drawer */}
        {activeDrawer && activeDrawer !== 'layers' && (
          <div className="glass-strong absolute right-0 top-0 z-[1050] flex h-full w-[380px] max-w-[75%] flex-col border-l border-line slide-up">
            <div className="flex flex-none items-center border-b border-line">
              {[
                { id: 'route', label: 'ROTTA' },
                { id: 'anchors', label: 'ANCORE' },
                { id: 'weather', label: 'METEO' },
                { id: 'log', label: 'DIARIO' },
                { id: 'race', label: 'REGATA' },
              ].map((t) => {
                const active = activeDrawer === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveDrawer(t.id)}
                    className={`min-w-0 flex-1 border-b-[3px] py-3.5 text-[calc(12px*var(--fs))] font-bold transition-all ${
                      active
                        ? 'border-phos bg-phos/15 text-phos'
                        : 'border-transparent text-paper'
                    }`}
                  >
                    {t.label}
                  </button>
                )
              })}
              <button
                type="button"
                aria-label="Chiudi"
                onClick={() => setActiveDrawer(null)}
                className="flex h-full w-11 flex-none items-center justify-center border-l border-line text-fog hover:text-paper"
              >
                ✕
              </button>
            </div>
            <div className="scroll-y min-h-0 flex-1">
              {activeDrawer === 'route' && (
                <RoutePanel
                  route={route}
                  routeOptions={routeOptions}
                  computing={computing}
                  duration={duration}
                  gpsOk={gpsOk}
                  bridgeConfigured={Boolean(wsUrl)}
                  autopilot={autopilot}
                  offline={offline}
                  boatPosition={gpsOk ? { lat: geo.lat, lon: geo.lon } : null}
                  gribStatus={gribStatus}
                />
              )}
              {activeDrawer === 'anchors' && (
                <AnchoragePanel
                  anchorages={anchorages}
                  onSelect={(a) =>
                    useAppStore.setState({
                      follow: false,
                      view: { ...view, center: { lat: a.lat, lon: a.lon } },
                    })
                  }
                  gpsOk={gpsOk}
                  anchorWatch={anchorWatch}
                  radius={anchorRadius}
                  onRadiusChange={useAppStore.getState().setAnchorRadius}
                  onDropAnchor={dropAnchor}
                  onRaiseAnchor={raiseAnchor}
                  watchDistance={watchDistance}
                  alarmActive={anchorAlarmActive}
                  onMuteAlarm={() => setAlarmMuted(true)}
                  band={anchorBandText}
                  planPosition={gpsOk ? { lat: geo.lat, lon: geo.lon } : { lat: view.center.lat, lon: view.center.lon, fromMap: true }}
                  depthLive={depthLive}
                  weather={weather}
                />
              )}
              {activeDrawer === 'weather' && (
                <WeatherDetail weather={weather} />
              )}
              {activeDrawer === 'log' && <TrackPanel track={track} gpsOk={gpsOk} />}
              {activeDrawer === 'race' && <RacePanel geo={geo} ideal={raceIdeal} />}
              {activeDrawer === 'marks' && <MarksPanel geo={geo} depthLive={depthLive} draftM={boat.draftM ?? 1.9} />}
              {activeDrawer === 'sightings' && <SightingsPanel geo={geo} depthLive={depthLive} draftM={boat.draftM ?? 1.9} />}
              {activeDrawer === 'medical' && <EmergencyPanel geo={geo} route={route} mob={mob} />}
            </div>
          </div>
        )}
      </div>

      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        aisMode={aisMode}
        onAisModeChange={useAppStore.getState().setAisMode}
        wsUrl={wsUrl}
        onWsUrlChange={useAppStore.getState().setWsUrl}
        aishubUser={aishubUser}
        onAishubUserChange={useAppStore.getState().setAishubUser}
        aisStatus={aisStatus}
        signalK={signalK}
        onSignalKChange={useAppStore.getState().setSignalK}
        signalKStatus={sk.status}
        signalKData={sk.data}
        signalKVessels={Object.keys(sk.vessels).length}
        windAlarm={{
          on: windAlarm.on,
          setOn: (v) => useAppStore.getState().setWindAlarm({ on: v }),
          threshold: windAlarm.threshold,
          setThreshold: (v) => useAppStore.getState().setWindAlarm({ threshold: v }),
        }}
        weatherError={weather.error}
      />

      {nightMode && (
        <>
          <div className="night-overlay absolute inset-0 z-[3000]" />
          <div className="night-dim absolute inset-0 z-[3001]" />
        </>
      )}
    </div>
  )
}

function WeatherDetail({ weather }) {
  const { wind, wave, pressure, hourly } = weather
  if (!hourly) return <div className="p-4 text-sm text-fog">Caricamento meteo…</div>
  const now = Date.now()
  // Le ore da adesso alle prossime 24 (la serie parte da ieri)
  const next24 = hourly.filter((h) => {
    const t = new Date(h.t).getTime()
    return t >= now - 3600 * 1000 && t < now + 24 * 3600 * 1000
  })
  return (
    <div className="p-3 space-y-3">
      <div>
        <div className="label pb-1">Vento attuale</div>
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-md border border-line bg-surface p-2">
            <div className="label">Velocità</div>
            <div className="font-mono text-lg font-bold text-phos">
              {wind?.speed != null ? wind.speed.toFixed(0) : '--'}
              <span className="text-[calc(10px*var(--fs))] text-fog ml-1">kn</span>
            </div>
          </div>
          <div className="rounded-md border border-line bg-surface p-2">
            <div className="label">Raffica</div>
            <div className="font-mono text-lg font-bold text-warn">
              {wind?.gust != null ? wind.gust.toFixed(0) : '--'}
              <span className="text-[calc(10px*var(--fs))] text-fog ml-1">kn</span>
            </div>
          </div>
          <div className="rounded-md border border-line bg-surface p-2">
            <div className="label">Direz.</div>
            <div className="font-mono text-lg font-bold text-paper">
              {wind?.dir != null ? formatDeg(wind.dir) : '---'}°
              <div className="text-[calc(10px*var(--fs))] text-fog">{wind?.dir != null ? cardinal(wind.dir) : ''}</div>
            </div>
          </div>
        </div>
      </div>
      <div>
        <div className="label pb-1">Onda</div>
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-md border border-line bg-surface p-2">
            <div className="label">Altezza</div>
            <div className="font-mono text-lg font-bold text-paper">
              {wave?.height != null ? wave.height.toFixed(1) : '--'}
              <span className="text-[calc(10px*var(--fs))] text-fog ml-1">m</span>
            </div>
          </div>
          <div className="rounded-md border border-line bg-surface p-2">
            <div className="label">Periodo</div>
            <div className="font-mono text-lg font-bold text-paper">
              {wave?.period != null ? wave.period.toFixed(0) : '--'}
              <span className="text-[calc(10px*var(--fs))] text-fog ml-1">s</span>
            </div>
          </div>
          <div className="rounded-md border border-line bg-surface p-2">
            <div className="label">Direz.</div>
            <div className="font-mono text-lg font-bold text-paper">
              {wave?.dir != null ? formatDeg(wave.dir) : '---'}°
            </div>
          </div>
        </div>
      </div>
      <div>
        <div className="label pb-1">Pressione</div>
        <div className="rounded-md border border-line bg-surface p-2">
          <div className="font-mono text-lg font-bold text-paper">
            {pressure ? pressure.value.toFixed(0) : '--'}
            <span className="text-[calc(10px*var(--fs))] text-fog ml-1">hPa</span>
          </div>
          {pressure?.trend3h != null && (
            <div className={`text-xs ${pressure.trend3h < -0.8 ? 'text-danger' : pressure.trend3h > 0.8 ? 'text-phos' : 'text-fog'}`}>
              Tendenza 3h: {pressure.trend3h > 0 ? '+' : ''}{pressure.trend3h.toFixed(1)} hPa
            </div>
          )}
        </div>
      </div>
      <div>
        <div className="label pb-1">Prossime 24h</div>
        <div className="rounded-md border border-line bg-surface p-2 space-y-1 max-h-[300px] scroll-y">
          {next24.map((h, i) => (
            <div key={i} className="flex items-center justify-between text-xs">
              <span className="text-fog font-mono w-12">
                {new Date(h.t + 'Z').toLocaleTimeString('it-IT', { hour: '2-digit' })}
              </span>
              <span className="font-mono text-phos">{h.wind?.toFixed(0) ?? '--'}kn</span>
              <span className="font-mono text-warn">↑{h.gust?.toFixed(0) ?? '--'}</span>
              <span className="text-fog text-[calc(10px*var(--fs))] w-8">{h.windDir != null ? cardinal(h.windDir) : ''}</span>
              <span className="font-mono text-paper text-[calc(10px*var(--fs))]">{h.wave?.toFixed(1) ?? '--'}m</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
