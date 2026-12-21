import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { formatCoord, formatDeg, metersToNm, haversine, bearing, cardinal } from '../../lib/geo.js'
import { useAppFields, useAppStore } from '../../store/useAppStore.js'
import { logStep, failStep, hideLoadingScreen } from '../../lib/debugLogger.js'
import { EMODNET_WMS_URL, EMODNET_DEPTH_LAYER, isobathSld } from '../../lib/isobaths.js'
import { SEAGRASS_WMS_URL, SEAGRASS_LAYER, seagrassSld } from '../../lib/seagrass.js'
import { DepthZoneLayer, IsobathLayer, ensurePane } from '../../lib/isobathLayer.js'
import { FineDepthZoneLayer } from '../../lib/fineDepthZones.js'
import SearchBox from './SearchBox.jsx'
import { seaPoint } from '../../lib/placeSearch.js'
import { ShomReliefLayer } from '../../lib/shomRelief.js'
import { HdIsobathLayer } from '../../lib/hdIsobathLayer.js'
import { LIGURIA_ISOBATH_SOURCE } from '../../lib/liguriaIsobaths.js'
import { BALEARI_ISOBATH_SOURCE } from '../../lib/baleariIsobaths.js'
import { CoastBandLayer } from '../../lib/coastBandLayer.js'
import { ruleTiming } from '../../data/coastRules.js'
import { ProtectedAreasLayer } from '../../lib/protectedAreasLayer.js'
import { OrdinancesLayer } from '../../lib/ordinancesLayer.js'
import { BeachBarsLayer } from '../../lib/beachBarsLayer.js'
import { YciClubsLayer } from '../../lib/yciClubsLayer.js'
import { ampContext, ampPageFor, ampPopupHTML } from '../../lib/ampRules.js'
import { LiguriaHabitatLayer, LiguriaPosidoniaOverview } from '../../lib/liguriaHabitat.js'

// Isobate calcolate nell'app da qui in su (sotto: immagini del server
// EMODnet). Allo zoom 12 il calcolo copriva un'area troppo larga e su iPad
// bloccava lo zoom col pizzico per 1-2 secondi
const ISOBATH_VECTOR_MIN_ZOOM = 13
import ConnectivityIndicator from './ConnectivityIndicator.jsx'
import { BigValue, Position } from '../InstrumentPanel.jsx'
import { MiniWind } from '../WindPanel.jsx'
import { tripTitle } from '../../lib/diary.js'
import { RainLayer } from '../../lib/rainLayer.js'
import { timesOf } from '../../lib/gribAt.js'
import MapContextMenu from './MapContextMenu.jsx'
import DepthHover, { formatDepth } from './DepthHover.jsx'
import { depthHere } from '../../lib/depthHere.js'
import MeteogramPopup from './MeteogramPopup.jsx'
import WaypointPopup from './WaypointPopup.jsx'
import { LandTintLayer } from '../../lib/landTintLayer.js'
import { TimoneChartLayer } from '../../lib/timoneChartLayer.js'
import RulerTool from './RulerTool.jsx'
import { beforeStart, coursePoints, courseTarget, moveCoursePoint, moveLineEnd, pickOnCourse, raceStats, timerShown } from '../../lib/race.js'
import RaceClock from '../RaceClock.jsx'
import { MarksLayer } from '../../lib/marksLayer.js'
import { markDrawer, newMark } from '../../lib/marks.js'
import { isSighting } from '../../lib/sightings.js'
import { DOLPHIN_BUTTON } from '../../lib/sightingIcons.js'
import AreaDownloadTool from './AreaDownloadTool.jsx'
import { setOfflineLayers, holdDownloads } from '../../lib/offlinePack.js'
import { startStallLog } from '../../lib/stallLog.js'
import { SEA_LAYERS, FRONTS_LEGEND, makeFrontsLayer, makeSeaLayer, seaLayerInfo, seaRangeText } from '../../lib/seaLayers.js'
import { OfflineZonesLayer } from '../../lib/offlineZonesLayer.js'
import SailModeButtons from '../SailModeButtons.jsx'
import {
  Anchor,
  Crosshair,
  Hand,
  Layers,
  Search,
  LifeBuoy,
  Cross,
  Route as RouteIcon,
  Moon,
  Navigation2,
  Settings,
  ChevronLeft,
  ChevronRight,
  Waves,
  Sun,
  Bookmark, Menu,
  Ruler,
  CloudDownload,
} from 'lucide-react'

// Tempo che manca all'arrivo: "2h 15m", "45m"
const timeLeft = (ms) => {
  const mins = Math.max(0, Math.round(ms / 60000))
  const h = Math.floor(mins / 60)
  return h > 0 ? `${h}h ${String(mins % 60).padStart(2, '0')}m` : `${mins}m`
}

// "2026-11-07" → "7 nov"
const dayText = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })

// ============================================================
// Marker HTML helpers — Leaflet divIcon
// ============================================================
// Scale di colore di vento (nodi) e correnti (nodi): frecce e legenda
const WIND_SCALE = [
  [8, '#1F6FE0', '< 8'],
  [14, '#0B9B4A', '8–14'],
  [20, '#F08C00', '14–20'],
  [28, '#E2361E', '20–28'],
  [Infinity, '#B5179E', '> 28'],
]
const CURRENT_SCALE = [
  [0.3, '#26C6DA', '< 0,3'],
  [0.7, '#039BE5', '0,3–0,7'],
  [1.2, '#1565C0', '0,7–1,2'],
  [Infinity, '#7B1FA2', '> 1,2'],
]
const scaleColor = (scale, v) => scale.find(([max]) => v < max)[1]

// Profondità a centrobarca, accanto alla freccia (non ruota con la rotta).
// Ecoscandaglio (Signal K): valore vero, rosso sotto la soglia. Shom (griglia
// 10 m): valore e rosso sotto pescaggio + margine. EMODnet (~115 m): "≈"
// solo al largo, mai rosso; vicino alla costa e in porto "— m" grigio
// Etichetta del fondale accanto alla barca. shown: { text, where, shallow } (depthShown)
function boatDepthEl(shown) {
  const shallow = shown?.shallow
  const bg = shallow ? '#FF5252' : 'rgb(var(--rgb-abyss) / 0.9)'
  const fg = shallow ? '#0a1620' : shown?.text ? 'var(--color-paper)' : 'var(--color-fog)'
  const value = !shown?.text ? '— m' : `${shown.text} m${shown.where === 'ECO' ? '<span style="font-size:0.6em;margin-left:5px;opacity:0.75">ECO</span>' : ''}`
  return L.divIcon({
    className: 'timone-marker',
    html: `<div style="white-space:nowrap;background:${bg};color:${fg};border:1.5px solid ${shallow ? '#0a1620' : fg};border-radius:6px;padding:1px 7px;font:700 calc(15px * var(--fs)) var(--font-mono);box-shadow:0 2px 6px rgba(0,0,0,0.5)">${value}</div>`,
    iconSize: null,
    iconAnchor: [-20, 14], // a destra della freccia
  })
}

// Cosa mostrare del fondale: l'ecoscandaglio vince, poi la fonte migliore della
// carta (depthHere). Rosso sotto pescaggio + margine, per tutte le fonti
function depthShown(live, here, warnBelow, where) {
  if (live) return { text: formatDepth(live.depth), where: 'ECO', shallow: live.shallow }
  if (!here) return { text: null, where }
  return { text: here.text, where: here.label === 'modello' ? 'MODELLO' : 'CARTA', shallow: here.shallowBy < warnBelow }
}

function boatMarkerEl(cog) {
  const rot = cog != null ? cog : 0
  return L.divIcon({
    className: 'timone-marker',
    html: `<svg width="32" height="32" viewBox="0 0 32 32" style="transform:rotate(${rot}deg);filter:drop-shadow(0 2px 6px rgba(0,0,0,0.7))">
      <polygon points="16,2 26,28 16,22 6,28" fill="#E8F0F5" stroke="#0a1620" stroke-width="2"/>
      <circle cx="16" cy="14" r="2" fill="#5EE6C8"/>
    </svg>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  })
}

const IDEAL_COLOR = '#B388FF' // rotta ideale della regata (anche nella legenda della scheda)

function waypointMarkerEl(index, active) {
  const color = active ? '#5EE6C8' : '#E8F0F5'
  return L.divIcon({
    className: 'timone-marker',
    html: `<div style="width:30px;height:30px;border-radius:50%;background:#0a1620;border:2.5px solid ${color};color:${color};display:flex;align-items:center;justify-content:center;font:bold 12px 'JetBrains Mono',monospace;box-shadow:0 2px 8px rgba(0,0,0,0.6),0 0 0 1px rgba(0,0,0,0.4);">${index}</div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  })
}

function mobMarkerEl() {
  return L.divIcon({
    className: 'timone-marker',
    html: `<div style="width:36px;height:36px;border-radius:50%;background:#FF5252;border:3px solid #E8F0F5;color:#0a1620;display:flex;align-items:center;justify-content:center;font:bold 11px 'JetBrains Mono',monospace;box-shadow:0 0 16px #FF5252,0 4px 8px rgba(0,0,0,0.6);animation:pulse-soft 1s ease-in-out infinite;">MOB</div>`,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  })
}

function anchorageMarkerEl(color) {
  return L.divIcon({
    className: 'timone-marker',
    html: `<div style="width:24px;height:24px;border-radius:50%;background:#0a1620;border:2px solid ${color};color:${color};font-size:13px;line-height:1;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,0.6);">⚓</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  })
}

function vesselMarkerEl(rot) {
  return L.divIcon({
    className: 'timone-marker',
    html: `<svg width="24" height="24" viewBox="0 0 24 24" style="transform:rotate(${rot}deg)">
      <polygon points="12,2 20,22 12,17 4,22" fill="#5EE6C8" stroke="#0a1620" stroke-width="1.5"/>
    </svg>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  })
}

// I nomi scritti a mano (diario) non devono diventare codice della pagina
const escapeHTML = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function popupHTML(title, lines) {
  const rows = lines
    .map(
      (l) =>
        `<div style="font-size:calc(11px*var(--fs));color:${l.color || 'var(--color-paper)'};margin-top:2px">${l.label}: <b style="font-family:'JetBrains Mono',monospace">${l.value}</b></div>`
    )
    .join('')
  return `<div style="min-width:160px">
    <div style="font-weight:600;color:var(--color-paper);font-size:calc(13px*var(--fs));margin-bottom:4px">${title}</div>
    ${rows}
  </div>`
}

// ============================================================
// Tile layer URLs
// ============================================================
const TILES = {
  bathy: {
    url: 'https://tiles.emodnet-bathymetry.eu/2020/baselayer/web_mercator/{z}/{x}/{y}.png',
    attribution: '© EMODnet Bathymetry',
    maxZoom: 13,
    opacity: 0.65,
  },
  // Carte di base Esri, senza chiave (CARTO ora richiede una API key)
  bases: {
    chart: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
      attribution: '© Esri, HERE, Garmin, © OpenStreetMap contributors',
      maxNativeZoom: 19,
      opacity: 0.92,
    },
    dark: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      attribution: '© Esri, HERE, Garmin, © OpenStreetMap contributors',
      maxNativeZoom: 16,
      opacity: 1,
    },
    // Satellite: costa reale e fondale visibile (sabbia / posidonia / scogli) per ancorare
    satellite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: '© Esri, Maxar, Earthstar Geographics',
      maxNativeZoom: 19,
      opacity: 1,
    },
  },
  seamarks: {
    url: 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png',
    attribution: '© OpenSeaMap',
    maxZoom: 18,
    opacity: 0.95,
  },
}

function makeBaseLayer(style) {
  const b = TILES.bases[style] || TILES.bases.chart
  return L.tileLayer(b.url, {
    attribution: b.attribution,
    maxZoom: 20,
    maxNativeZoom: b.maxNativeZoom,
    opacity: b.opacity,
    zIndex: 1,
  })
}

// ============================================================
// MapView main — Leaflet based
// ============================================================
// Zoom all'apertura: scala da 100 m / 0,06 nm alle latitudini italiane (il massimo è 20)
const OPEN_ZOOM = 17.5

// Scala in miglia nautiche e, sotto, la stessa lunghezza in metri (1 nm =
// 1852 m): una sola barra, così miglia e metri corrispondono sempre
const NauticalScale = L.Control.Scale.extend({
  _addScales(options, className, container) {
    this._nmScale = L.DomUtil.create('div', className, container)
    L.Control.Scale.prototype._addScales.call(this, options, className, container)
  },
  _updateScales(maxMeters) {
    const maxNm = maxMeters / 1852
    // Sotto il miglio a due decimali (0,15 nm): passi di 0,05, sotto 0,1 di 0,01
    const step = maxNm >= 0.1 ? 0.05 : 0.01
    const nm = maxNm >= 1 ? this._getRoundNum(maxNm) : Math.max(step, Math.floor(maxNm / step + 1e-9) * step)
    const label = maxNm >= 1 ? String(nm) : nm.toFixed(2).replace('.', ',')
    const meters = nm * 1852
    const metric = meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(meters < 10000 ? 1 : 0).replace('.', ',')} km`
    this._updateScale(this._nmScale, `${label} nm`, nm / maxNm)
    this._updateScale(this._mScale, metric, nm / maxNm)
  },
})

function NavValue({ label, value, unit }) {
  return (
    <div className="text-center">
      <div className="text-[calc(28px*var(--fs))] font-bold leading-none text-paper">
        {value}
        {unit && <span className="pl-1 text-[calc(13px*var(--fs))] font-semibold text-fog">{unit}</span>}
      </div>
      <div className="pt-0.5 text-[calc(10px*var(--fs))] font-semibold text-fog">{label}</div>
    </div>
  )
}

export default function MapView({
  geo,
  weather,
  windField,
  currentField,
  hourly = null, // previsioni orarie e barografo: la pressione per la marea
  baro = null,
  vessels,
  anchorages,
  route,
  parks,
  trackSegments = [],
  trackRec = null, // { paused, distanceNm, mode, onMode } mentre si registra
  onTrackStart = null, // fa partire la traccia (null: senza GPS o già partita)
  windHud, // vento in piccolo sotto SOG e COG (undefined: non si mostra)
  offlineDl = null, // % della carta offline in scaricamento
  depthLive = null, // { depth, shallow } dall'ecoscandaglio (Signal K)
  shownTracks = [],
  mob,
  routeOptions,
  onDropMob,
  mobEst = null, // { lat, lon, radiusM, minutes, active } stima di deriva del MOB
  raceRoute = null, // rotta ideale verso la boa (points, legs)
  grib = null, // previsioni dell'area inquadrata, per il menu della pressione lunga
}) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const tileLayerRefs = useRef({})
  const toolsRef = useRef({}) // strumenti aperti (righello, zona offline)
  const markersRef = useRef({
    boat: null,
    mob: null,
    vessels: new Map(),
    anchorages: new Map(),
    waypoints: new Map(),
    watch: null,
  })
  const layerGroupRefs = useRef({
    route: null,
    routeOptions: null,
    track: null,
    parks: null,
  })

  const [mapReady, setMapReady] = useState(false)
  // Carta TIMONE non disponibile (niente WebGL, memoria): resta la carta Esri
  const [chartFailed, setChartFailed] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [meteoPoint, setMeteoPoint] = useState(null)
  const [waypointPopupId, setWaypointPopupId] = useState(null)

  const {
    view,
    setView,
    follow,
    setFollow,
    layers,
    toggleLayer,
    baseStyle,
    leftPanelOpen,
    setLeftPanelOpen,
    astroOpen,
    setAstroOpen,
    windOpen,
    setWindOpen,
    activeDrawer,
    setActiveDrawer,
    setSettingsOpen,
    nightMode,
    setNightMode,
    dayTheme,
    setDayTheme,
    setRouteEditing,
    activeRouteOption,
    coastBand,
  } = useAppFields('view', 'setView', 'follow', 'setFollow', 'layers', 'toggleLayer', 'baseStyle', 'leftPanelOpen', 'setLeftPanelOpen', 'astroOpen', 'setAstroOpen', 'windOpen', 'setWindOpen', 'activeDrawer', 'setActiveDrawer', 'setSettingsOpen', 'nightMode', 'setNightMode', 'dayTheme', 'setDayTheme', 'setRouteEditing', 'activeRouteOption', 'coastBand')

  // Ultima scheda aperta del pannello (rotta, ancore, meteo, registro): la
  // linguetta MENU riapre quella
  const raceCourse = useAppStore((s) => s.raceCourse)
  const racePicking = useAppStore((s) => s.racePicking)
  const raceTarget = courseTarget(raceCourse)
  const raceInfo = raceStats(geo, raceTarget)
  const racePreStart = beforeStart(raceCourse) // si pianifica: niente rotta dalla barca
  const raceEditing = racePicking === 'edit' // i punti si trascinano sulla carta
  const marks = useAppStore((s) => s.marks)
  const markEdit = useAppStore((s) => s.markEdit)
  const markPicking = useAppStore((s) => s.markPicking)
  const marksLayerRef = useRef(null)
  const lastDrawerRef = useRef('route')
  useEffect(() => {
    if (['route', 'anchors', 'weather', 'log', 'race'].includes(activeDrawer)) lastDrawerRef.current = activeDrawer
  }, [activeDrawer])

  // Actions via store (per click handler)
  const addWaypoint = (lat, lon) =>
    useAppStore.setState((s) => ({
      routeDraft: {
        ...s.routeDraft,
        waypoints: [
          ...s.routeDraft.waypoints,
          { id: `w${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`, lat, lon, name: `WP${s.routeDraft.waypoints.length + 1}` },
        ],
      },
    }))
  const removeWaypoint = (id) =>
    useAppStore.setState((s) => ({
      routeDraft: {
        ...s.routeDraft,
        waypoints: s.routeDraft.waypoints.filter((w) => w.id !== id),
      },
    }))
  // Nuovo waypoint tra il waypoint `index` e il successivo (tap sulla linea)
  const insertWaypoint = (index, lat, lon) =>
    useAppStore.setState((s) => {
      const wps = [...s.routeDraft.waypoints]
      wps.splice(index + 1, 0, { id: `w${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`, lat, lon })
      return { routeDraft: { ...s.routeDraft, waypoints: wps.map((w, i) => ({ ...w, name: `WP${i + 1}` })) } }
    })
  const moveWaypoint = (id, lat, lon) =>
    useAppStore.setState((s) => ({
      routeDraft: {
        ...s.routeDraft,
        waypoints: s.routeDraft.waypoints.map((w) => (w.id === id ? { ...w, lat, lon } : w)),
      },
    }))

  // Fondale di sicurezza della carta TIMONE: pescaggio + 1 m
  const safetyDepth = (boat) => Math.max(1, Math.ceil((boat?.draftM || 2) + 1))
  // Carta di base: la Carta TIMONE (MapLibre) o le carte Esri
  const makeBase = (style) => {
    if (style !== 'timone') return makeBaseLayer(style)
    // Scelta di nuovo a mano: si riprova anche se prima era caduta
    setChartFailed(false)
    const st = useAppStore.getState()
    return new TimoneChartLayer({
      safety: safetyDepth(st.boat),
      seamarks: !!st.layers.seamarks,
      landDetail: !!st.layers.landDetail,
      fallback: () => makeBaseLayer('chart'),
      onFallback: () => setChartFailed(true),
    })
  }

  // === Init map (once) ===
  useEffect(() => {
    logStep('MapView useEffect starting')
    if (!containerRef.current || mapRef.current) {
      logStep('MapView skipped')
      return
    }

    try {
      logStep('Creating Leaflet map')
      // Un tap col dito si muove di qualche pixel: oltre 3 (il valore di
      // Leaflet) diventava un trascinamento e il tap si perdeva (waypoint)
      L.Draggable.prototype.options.clickTolerance = 10
      const map = L.map(containerRef.current, {
        center: [view.center.lat, view.center.lon],
        zoom: view.zoom || 11,
        minZoom: 3,
        maxZoom: 20,
        // Mezzi scatti (pulsanti +/− e pizzico): ingrandimento più graduale
        zoomSnap: 0.5,
        zoomDelta: 0.5,
        zoomControl: false,
        attributionControl: true,
        touchZoom: true,
        tap: false,
        preferCanvas: false,
      })

      L.control.zoom({ position: 'bottomright' }).addTo(map)
      // Crediti delle carte chiusi in "ⓘ Fonti" (la riga lunga a 9 pt non si
      // leggeva e copriva la scala): un tocco li apre, un altro li chiude
      const attribution = map.attributionControl.getContainer()
      attribution.classList.add('attr-collapsed')
      L.DomEvent.on(attribution, 'click', (e) => {
        if (e.target.closest('a') && !attribution.classList.contains('attr-collapsed')) return
        L.DomEvent.stop(e)
        attribution.classList.toggle('attr-collapsed')
      })
      new NauticalScale({ metric: true, imperial: false, position: 'bottomleft', maxWidth: 200 }).addTo(map)

      // Tile layers — zIndex fisso: l'ordine resta giusto anche
      // quando un livello viene spento e riacceso
      const imagery = baseStyle === 'satellite'
      const timoneOn = baseStyle === 'timone'
      tileLayerRefs.current.base = makeBase(baseStyle)
      tileLayerRefs.current.baseStyle = baseStyle
      tileLayerRefs.current.bathy = L.tileLayer(TILES.bathy.url, {
        attribution: TILES.bathy.attribution,
        // Oltre z13 (nativo) il rilievo ingrandito impasta anche la terra:
        // si nasconde e restano isobate e acque basse, ricalcolate a ogni zoom
        maxZoom: 13,
        maxNativeZoom: 13,
        opacity: TILES.bathy.opacity,
        zIndex: 2,
      })
      // Praterie di posidonia (EMODnet Seabed Habitats) + tipi di fondale
      // dell'Atlante della Regione Liguria, più dettagliato
      const seagrass = L.tileLayer.wms(SEAGRASS_WMS_URL, {
        layers: SEAGRASS_LAYER,
        format: 'image/png',
        transparent: true,
        version: '1.1.1',
        sld_body: seagrassSld(),
        tileSize: 512,
        minZoom: 10,
        maxZoom: 20,
        updateWhenZooming: false,
        updateWhenIdle: true,
        attribution: '© EMODnet Seabed Habitats',
        zIndex: 3,
      })
      tileLayerRefs.current.posidonia = L.layerGroup([seagrass, new LiguriaPosidoniaOverview(), new LiguriaHabitatLayer()])
      // Isobate 2–1000 m + acque basse. Vista d'insieme (z9–12): immagini
      // calcolate dal server EMODnet. Da z13: vettoriali, calcolate nell'app
      // dalla griglia delle profondità, nitide a ogni zoom.
      tileLayerRefs.current.isobaths = L.tileLayer.wms(EMODNET_WMS_URL, {
        layers: EMODNET_DEPTH_LAYER,
        format: 'image/png',
        transparent: true,
        version: '1.1.1',
        sld_body: isobathSld({ imagery }),
        interpolations: 'bilinear', // isobate morbide invece che "a scalini" sulle celle da ~115 m
        tileSize: 512,
        minZoom: 9, // sotto: troppo fitte e pesanti da calcolare
        // Fino a mezzo scatto prima delle calcolate (zoom a mezzi scatti):
        // nessun buco tra le due
        maxZoom: ISOBATH_VECTOR_MIN_ZOOM - 0.5,
        maxNativeZoom: ISOBATH_VECTOR_MIN_ZOOM - 1,
        updateWhenZooming: false, // ~1 s per tassello lato server: solo lo zoom finale
        updateWhenIdle: true,
        attribution: '© EMODnet Bathymetry',
        zIndex: 4,
      })
      tileLayerRefs.current.isobathsImagery = imagery
      tileLayerRefs.current.isobathVector = new IsobathLayer({
        imagery,
        minZoom: ISOBATH_VECTOR_MIN_ZOOM,
        attribution: '© EMODnet Bathymetry',
      })
      // Isobate ogni metro dai rilievi Shom, dove ci sono (public/isobaths-hd):
      // nella loro area le EMODnet si nascondono
      // Copertura delle isobate di dettaglio (Shom, Regione Liguria, Baleari) unita
      const coverage = { shom: null, liguria: null, baleari: null }
      const setCoverage = (source, rings) => {
        if (coverage[source] === rings) return
        coverage[source] = rings
        const all = Object.values(coverage).flatMap((r) => r || [])
        tileLayerRefs.current.isobathVector.setHdCoverage(all.length ? all : null)
      }
      tileLayerRefs.current.isobathHd = new HdIsobathLayer({
        imagery,
        onCoverage: (rings) => setCoverage('shom', rings),
      })
      // Isobate multibeam della Regione Liguria: sotto costa molto più fedeli di EMODnet
      tileLayerRefs.current.isobathLiguria = new HdIsobathLayer({
        imagery,
        source: LIGURIA_ISOBATH_SOURCE,
        attribution: '© Regione Liguria – isobate di dettaglio (rilievi multibeam)',
        onCoverage: (rings) => setCoverage('liguria', rings),
      })
      // Isobate ogni metro del MITECO (Ibiza, Formentera, Menorca)
      tileLayerRefs.current.isobathBaleari = new HdIsobathLayer({
        imagery,
        source: BALEARI_ISOBATH_SOURCE,
        attribution: '© MITECO – Ecocartografía del litoral (2008)',
        onCoverage: (rings) => setCoverage('baleari', rings),
      })
      // Rilievo HD del Shom (Corsica, Costa Azzurra): sopra le carte, sotto le isobate
      map.createPane('reliefPane').style.zIndex = 240
      tileLayerRefs.current.shomRelief = new ShomReliefLayer({ pane: 'reliefPane' })
      // Fari e boe sopra le isobate vettoriali (pane 250)
      map.createPane('seamarkPane').style.zIndex = 260
      tileLayerRefs.current.seamarks = L.tileLayer(TILES.seamarks.url, {
        attribution: TILES.seamarks.attribution,
        maxZoom: 20,
        maxNativeZoom: 18,
        opacity: TILES.seamarks.opacity,
        pane: 'seamarkPane',
      })

      // Fascia dalla costa delle ordinanze balneari (da zoom 14)
      tileLayerRefs.current.coastBand = new CoastBandLayer()

      // Add base + overlays based on layer state
      map.addLayer(tileLayerRefs.current.base)
      // Sul satellite il rilievo EMODnet coprirebbe il fondale visibile
      // La Carta TIMONE ha già fondali, isobate, fari e boe: quelli degli
      // altri strati si accendono solo con le carte Esri
      if (layers.bathy && !imagery && !timoneOn) map.addLayer(tileLayerRefs.current.bathy)
      if (layers.posidonia) map.addLayer(tileLayerRefs.current.posidonia)
      const depths = layers.isobaths && !timoneOn
      if (layers.shomRelief && !timoneOn) map.addLayer(tileLayerRefs.current.shomRelief)
      if (depths) map.addLayer(tileLayerRefs.current.isobaths)
      if (depths) map.addLayer(tileLayerRefs.current.isobathVector)
      if (depths) map.addLayer(tileLayerRefs.current.isobathHd)
      if (depths) map.addLayer(tileLayerRefs.current.isobathLiguria)
      if (depths) map.addLayer(tileLayerRefs.current.isobathBaleari)
      if (layers.seamarks && !timoneOn) map.addLayer(tileLayerRefs.current.seamarks)
      // Stessi strati (e URL) per scaricare la carta lungo le rotte
      setOfflineLayers({
        seamarks: tileLayerRefs.current.seamarks,
        bathy: tileLayerRefs.current.bathy,
        isobathsWms: tileLayerRefs.current.isobaths,
        shomRelief: tileLayerRefs.current.shomRelief,
      })
      if (layers.coastBand) map.addLayer(tileLayerRefs.current.coastBand)

      // Layer groups for routes, tracks, parks
      layerGroupRefs.current.route = L.layerGroup().addTo(map)
      layerGroupRefs.current.routeOptions = L.layerGroup().addTo(map)
      layerGroupRefs.current.track = L.layerGroup().addTo(map)
      layerGroupRefs.current.parks = L.layerGroup().addTo(map)

      // Traccia in registrazione (a tratti: le pause non si uniscono)
      const trackLine = L.polyline([], {
        color: '#FF3B30',
        weight: 3,
        opacity: 0.9,
      }).addTo(layerGroupRefs.current.track)
      markersRef.current.trackLine = trackLine
      // Tracce salvate mostrate dall'archivio
      layerGroupRefs.current.savedTracks = L.layerGroup().addTo(map)

      // Emit view changes
      const emitView = () => {
        const c = map.getCenter()
        const b = map.getBounds()
        const z = map.getZoom()
        setView({
          center: { lat: c.lat, lon: c.lng },
          zoom: z,
          bounds: {
            south: b.getSouth(),
            west: b.getWest(),
            north: b.getNorth(),
            east: b.getEast(),
          },
        })
      }
      map.on('moveend', emitView)
      // Subito anche all'apertura: senza uno spostamento della carta l'area
      // restava vuota e frecce del vento e previsioni a griglia non partivano
      emitView()
      map.on('dragstart', () => setFollow(false))
      // Solo gesti dell'utente: "segui barca" sposta la carta senza zoom né trascinamento
      map.on('zoom drag', holdDownloads)
      startStallLog(map, () => Object.keys(useAppStore.getState().layers).filter((k) => useAppStore.getState().layers[k]))
      map.on('click', (e) => {
        const st = useAppStore.getState()
        if (st.markPicking) {
          const p = { lat: e.latlng.lat, lon: e.latlng.lng }
          useAppStore.setState({ markPicking: false, activeDrawer: markDrawer(st.markEdit), markEdit: st.markEdit ? { ...st.markEdit, ...p } : newMark('mark', p) })
          return
        }
        if (st.racePicking === 'edit') return
        if (st.racePicking) {
          // Boe e linea di partenza vogliono più tocchi; poi si torna al pannello REGATA
          const picked = pickOnCourse(st.raceCourse, st.racePicking, { lat: e.latlng.lat, lon: e.latlng.lng })
          useAppStore.setState(picked.racePicking ? picked : { ...picked, activeDrawer: 'race' })
          return
        }
        if (st.routeEditing) {
          // Scheda aperta: il primo tocco la chiude, i successivi mettono i punti
          if (st.activeDrawer && st.activeDrawer !== 'layers') st.setActiveDrawer(null)
          else addWaypoint(e.latlng.lat, e.latlng.lng)
        }
      })

      mapRef.current = map
      setMapReady(true)
      logStep('Leaflet map ready', 'ok')
      hideLoadingScreen()

      // Se cambia solo l'altezza (barra del tempo che compare o sparisce) la
      // carta resta ferma: ricentrandola faceva un salto di mezza barra
      let boxW = containerRef.current.clientWidth
      let boxH = containerRef.current.clientHeight
      const ro = new ResizeObserver(() => {
        const { clientWidth: w, clientHeight: h } = containerRef.current || {}
        const still = boxH > 0 && w === boxW
        boxW = w
        boxH = h
        try { map.invalidateSize({ animate: false, pan: !still }) } catch (e) {}
      })
      ro.observe(containerRef.current)

      // Force invalidate after a moment (iOS Safari fix)
      setTimeout(() => {
        try { map.invalidateSize({ animate: false }) } catch (e) {}
      }, 300)
      setTimeout(() => {
        try { map.invalidateSize({ animate: false }) } catch (e) {}
      }, 1000)

      return () => {
        ro.disconnect()
        map.remove()
        mapRef.current = null
      }
    } catch (err) {
      console.error('Leaflet init error:', err)
      failStep('Leaflet init', err)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // === Layer visibility ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!map) return
    const refs = tileLayerRefs.current
    const imagery = baseStyle === 'satellite'
    // Carta TIMONE attiva e funzionante: i suoi fondali al posto degli altri
    const timoneOn = baseStyle === 'timone' && !chartFailed

    // Carta di base
    if (refs.baseStyle !== baseStyle) {
      map.removeLayer(refs.base)
      refs.base = makeBase(baseStyle)
      refs.baseStyle = baseStyle
      map.addLayer(refs.base)
    }
    refs.base.setSeamarks?.(!!layers.seamarks)
    refs.base.setLandDetail?.(!!layers.landDetail)
    // Gli scaricamenti per l'offline prendono anche la Carta TIMONE se è lo sfondo
    setOfflineLayers({ timoneChart: timoneOn })
    // Isobate: senza riempimento e chiare sul satellite
    if (refs.isobaths && refs.isobathsImagery !== imagery) {
      refs.isobaths.setParams({ sld_body: isobathSld({ imagery }) })
      refs.isobathsImagery = imagery
    }
    refs.isobathVector?.setImagery(imagery)
    refs.isobathHd?.setImagery(imagery)
    refs.isobathLiguria?.setImagery(imagery)
    refs.isobathBaleari?.setImagery(imagery)

    const setVis = (layer, visible) => {
      if (!layer) return
      if (visible && !map.hasLayer(layer)) map.addLayer(layer)
      if (!visible && map.hasLayer(layer)) map.removeLayer(layer)
    }
    const depths = layers.isobaths && !timoneOn
    setVis(refs.bathy, layers.bathy && !imagery && !timoneOn)
    setVis(refs.posidonia, layers.posidonia)
    setVis(refs.shomRelief, layers.shomRelief && !timoneOn)
    setVis(refs.isobaths, depths)
    setVis(refs.isobathVector, depths)
    setVis(refs.isobathHd, depths)
    setVis(refs.isobathLiguria, depths)
    setVis(refs.isobathBaleari, depths)
    setVis(refs.seamarks, layers.seamarks && !timoneOn)
    setVis(refs.coastBand, layers.coastBand)
  }, [baseStyle, chartFailed, layers.bathy, layers.posidonia, layers.shomRelief, layers.isobaths, layers.seamarks, layers.landDetail, layers.coastBand, mapReady])

  // Fondale di sicurezza della Carta TIMONE al cambio del pescaggio
  const draftM = useAppStore((s) => s.boat?.draftM)
  useEffect(() => {
    if (mapReady) tileLayerRefs.current.base?.setSafety?.(safetyDepth({ draftM }))
  }, [draftM, mapReady])

  // === Fasce di profondità personali (ancoraggio) ===
  const depthZones = useAppStore((s) => s.depthZones)
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return
    const refs = tileLayerRefs.current
    if (!refs.depthZones) refs.depthZones = new DepthZoneLayer({ attribution: '© EMODnet Bathymetry' })
    // In Liguria e alle Baleari: fasce di dettaglio dalle isobate di dettaglio; lì le EMODnet si tolgono
    if (!refs.fineDepthZones) {
      refs.fineDepthZones = new FineDepthZoneLayer({
        sources: [LIGURIA_ISOBATH_SOURCE, BALEARI_ISOBATH_SOURCE],
        attribution: '© Regione Liguria – isobate di dettaglio · © MITECO – Ecocartografía del litoral (2008)',
        onCoverage: (rings) => refs.depthZones.setHdCoverage(rings),
      })
    }
    refs.depthZones.setZones(depthZones)
    refs.fineDepthZones.setZones(depthZones)
    const on = layers.depthZones && depthZones.some((z) => z.on)
    for (const layer of [refs.depthZones, refs.fineDepthZones]) {
      if (on && !map.hasLayer(layer)) map.addLayer(layer)
      if (!on && map.hasLayer(layer)) map.removeLayer(layer)
    }
    // Con le fasce i bassi fondali azzurri delle isobate si tolgono
    refs.isobathVector?.setShallowBands(!on)
  }, [layers.depthZones, depthZones, mapReady])

  // === Temperatura del mare e clorofilla, solo se accese ===
  const [seaInfo, setSeaInfo] = useState({})
  const seaLayerEffect = (key, on) => () => {
    const map = mapRef.current
    if (!mapReady || !map || !on) return undefined
    let layer = null
    let alive = true
    seaLayerInfo(key).then((info) => {
      if (!alive) return
      setSeaInfo((s) => ({ ...s, [key]: info ?? 'none' }))
      if (!info) return
      layer = makeSeaLayer(key, info).addTo(map)
    })
    return () => {
      alive = false
      if (layer) map.removeLayer(layer)
      setSeaInfo((s) => ({ ...s, [key]: undefined }))
    }
  }
  useEffect(seaLayerEffect('seaTemp', layers.seaTemp), [layers.seaTemp, mapReady])
  useEffect(seaLayerEffect('chlorophyll', layers.chlorophyll), [layers.chlorophyll, mapReady])

  // === Fronti termici e di clorofilla (calcolati nel worker) ===
  const [frontsInfo, setFrontsInfo] = useState(null)
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || !layers.fronts) return undefined
    let layer = null
    let alive = true
    Promise.all([seaLayerInfo('seaTemp'), seaLayerInfo('chlorophyll')]).then(([sst, chl]) => {
      if (!alive) return
      setFrontsInfo(sst || chl ? { sst: sst?.date, chl: chl?.date } : 'none')
      if (sst || chl) layer = makeFrontsLayer(sst, chl).addTo(map)
    })
    return () => {
      alive = false
      if (layer) map.removeLayer(layer)
      setFrontsInfo(null)
    }
  }, [layers.fronts, mapReady])

  // === Carta CHIARA: terra più scura, staccata dal mare ===
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || (baseStyle !== 'chart' && baseStyle !== 'timone')) return undefined
    // Il velo sulla terra serve solo alla carta Esri (sulla TIMONE la terra è già staccata)
    const layer = baseStyle === 'chart' ? new LandTintLayer().addTo(map) : null
    // Carta di riserva sotto i tasselli: dove la carta manca (offline)
    // terra dalla costa OSM su sfondo mare
    const base = new LandTintLayer({ pane: 'offlineBasePane', zIndex: 150, color: '#efe9dc', fillOpacity: 1 }).addTo(map)
    map.getContainer().style.background = '#c4dbe9'
    return () => {
      if (layer) map.removeLayer(layer)
      map.removeLayer(base)
      map.getContainer().style.background = ''
    }
  }, [baseStyle, mapReady])

  // === Pioggia: radar e previsione, all'ora del cursore del tempo (lib/rainLayer.js) ===
  const rainRef = useRef(null)
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || !layers.rain) return undefined
    const layer = new RainLayer(map, { onInfo: (rainInfo) => useAppStore.setState({ rainInfo }) })
    rainRef.current = layer
    // Fuori da React: il cursore in PLAY cambia a ogni fotogramma
    const follow = (s) => {
      layer.setMode({ long: !s.rainFine, playing: s.isPlaying ? (s.rainFine ? 0.5 : s.playSpeed) : 0 })
      layer.setTime(s.timeOffset)
    }
    follow(useAppStore.getState())
    const stop = useAppStore.subscribe(follow)
    return () => {
      stop()
      layer.remove()
      rainRef.current = null
      useAppStore.setState({ rainInfo: null })
    }
  }, [layers.rain, mapReady])
  // A passi di ~100 m: il punto serve solo a dire quando arriva la pioggia
  const rainLat = geo.lat != null ? Math.round(geo.lat * 1000) / 1000 : null
  const rainLon = geo.lon != null ? Math.round(geo.lon * 1000) / 1000 : null
  useEffect(() => {
    rainRef.current?.setPoint(rainLat != null ? { lat: rainLat, lon: rainLon } : null)
  }, [rainLat, rainLon, layers.rain, mapReady])

  // === Mark personali ===
  // Toccarne uno apre la scheda, a meno di non stare mettendo punti sulla carta
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return undefined
    const layer = new MarksLayer((mark) => {
      const st = useAppStore.getState()
      if (st.routeEditing || st.racePicking || st.markPicking || toolsRef.current.rulerOn || toolsRef.current.areaOn) {
        map.fire('click', { latlng: L.latLng(mark.lat, mark.lon) })
      } else {
        useAppStore.setState({ markEdit: mark, activeDrawer: markDrawer(mark) })
      }
    })
    marksLayerRef.current = layer.addTo(map)
    return () => {
      map.removeLayer(layer)
      marksLayerRef.current = null
    }
  }, [mapReady])

  useEffect(() => {
    marksLayerRef.current?.setMarks(marks.filter((m) => (isSighting(m) ? layers.sightings : layers.marks)))
  }, [marks, layers.marks, layers.sightings, mapReady])

  // Mark nuovo non ancora salvato: un pallino dove finirà
  const markDraftAt = markEdit && !markEdit.id && markEdit.lat != null ? [markEdit.lat, markEdit.lon] : null
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || !markDraftAt) return undefined
    const dot = L.circleMarker(markDraftAt, { radius: 8, color: '#0a1620', weight: 2, fillColor: '#FFD54F', fillOpacity: 1, interactive: false }).addTo(map)
    return () => map.removeLayer(dot)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markDraftAt?.[0], markDraftAt?.[1], mapReady])

  // === Zone già scaricate per l'offline: dettaglio in verde, generale in azzurro ===
  useEffect(() => {
    const map = mapRef.current
    const levels = [layers.offlineZones && 'detail', layers.offlineZonesWide !== false && 'wide'].filter(Boolean)
    if (!mapReady || !map || !levels.length) return undefined
    const layer = new OfflineZonesLayer({ levels }).addTo(map)
    return () => map.removeLayer(layer)
  }, [layers.offlineZones, layers.offlineZonesWide, mapReady])

  // === Distanze della fascia costiera dalle impostazioni ===
  useEffect(() => {
    tileLayerRefs.current.coastBand?.setConfig(coastBand)
  }, [coastBand, mapReady])

  // === Cursore a croce mentre si traccia la rotta ===
  // (classList, non className di React: non tocca le classi di Leaflet)
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    el.classList.toggle('cursor-crosshair', !!route.editing)
  }, [route.editing, mapReady])

  // === All'apertura: barca al centro, a zoom di dettaglio ===
  const openedOnBoat = useRef(false)
  useEffect(() => {
    if (openedOnBoat.current || !mapReady || geo.lat == null) return
    const map = mapRef.current
    if (!map) return
    openedOnBoat.current = true
    map.setView([geo.lat, geo.lon], Math.min(OPEN_ZOOM, map.getMaxZoom()), { animate: false })
    setFollow(true)
  }, [geo.lat, geo.lon, mapReady, setFollow])

  // === Tap sulla carta fuori dal menu (rotta, ancore, meteo, log): si chiude ===
  // Riconosciuto qui (dito giù e su, poco spostamento) e non con il click di
  // Leaflet: sull'iPad il dito si muove di qualche pixel e Leaflet lo prende
  // per un trascinamento. Non in modifica rotta, righello o zona offline
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return undefined
    const el = map.getContainer()
    let start = null
    const down = (e) => {
      start = e.isPrimary ? { x: e.clientX, y: e.clientY, t: Date.now() } : null
    }
    const cancel = () => {
      start = null
    }
    const up = (e) => {
      const s = start
      start = null
      if (!s || !e.isPrimary || Date.now() - s.t > 500 || Math.hypot(e.clientX - s.x, e.clientY - s.y) > 12) return
      if (e.target.closest?.('.leaflet-control, .leaflet-marker-icon, .leaflet-popup')) return
      const st = useAppStore.getState()
      if (st.routeEditing || toolsRef.current.rulerOn || toolsRef.current.areaOn) return
      if (st.activeDrawer && st.activeDrawer !== 'layers') st.setActiveDrawer(null)
    }
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancel)
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
    }
  }, [mapReady])

  // === Cambio di sorgente GPS (iPad ⇄ Signal K): si torna sulla barca ===
  const gpsSource = useRef(geo.source)
  useEffect(() => {
    if (geo.source === gpsSource.current) return
    gpsSource.current = geo.source
    setFollow(true)
    const map = mapRef.current
    if (mapReady && map && geo.lat != null) map.setView([geo.lat, geo.lon], map.getZoom(), { animate: false })
  }, [geo.source, geo.lat, geo.lon, mapReady, setFollow])

  // === Follow boat ===
  const followedRef = useRef(false)
  useEffect(() => {
    if (!follow) followedRef.current = false
    if (!mapReady || !follow || geo.lat == null) return
    const map = mapRef.current
    if (!map) return
    const c = map.getCenter()
    // Qualche decina di pixel fuori centro va bene: se no, comparsa la barra
    // del tempo, il punto GPS dopo farebbe fare alla carta il salto evitato
    const size = map.getSize()
    const p = map.latLngToContainerPoint([geo.lat, geo.lon])
    const off = !followedRef.current || Math.hypot(p.x - size.x / 2, p.y - size.y / 2) > 45
    followedRef.current = true
    if (off && (Math.abs(geo.lat - c.lat) > 0.001 || Math.abs(geo.lon - c.lng) > 0.001)) {
      map.panTo([geo.lat, geo.lon], { animate: false })
    }
  }, [geo.lat, geo.lon, follow, mapReady])

  // === Boat marker ===
  useEffect(() => {
    if (!mapReady || geo.lat == null) return
    const map = mapRef.current
    if (!map) return
    if (!markersRef.current.boat) {
      markersRef.current.boat = L.marker([geo.lat, geo.lon], {
        icon: boatMarkerEl(geo.cog),
        zIndexOffset: 1000,
      }).addTo(map)
    } else {
      markersRef.current.boat.setLatLng([geo.lat, geo.lon])
      markersRef.current.boat.setIcon(boatMarkerEl(geo.cog))
    }
  }, [geo.lat, geo.lon, geo.cog, mapReady])

  // === Profondità a centrobarca ===
  const boatCfg = useAppStore((s) => s.boat)
  const [boatDepth, setBoatDepth] = useState(undefined) // undefined: in caricamento, null: senza dati
  const depthReq = useRef({ n: 0, lat: null, lon: null })
  useEffect(() => {
    if (geo.lat == null) return
    const r = depthReq.current
    if (r.lat != null && haversine(r.lat, r.lon, geo.lat, geo.lon) < 5) return
    r.lat = geo.lat
    r.lon = geo.lon
    const n = ++r.n
    depthHere(geo.lat, geo.lon)
      .then((d) => n === r.n && setBoatDepth(d))
      .catch(() => n === r.n && setBoatDepth(null))
  }, [geo.lat, geo.lon])

  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || geo.lat == null || (boatDepth === undefined && !depthLive)) return
    // L'ecoscandaglio, quando c'è, vince sulla carta
    const icon = boatDepthEl(depthShown(depthLive, boatDepth, boatCfg.draftM + boatCfg.safetyMarginM))
    if (!markersRef.current.depth) {
      markersRef.current.depth = L.marker([geo.lat, geo.lon], { icon, interactive: false, zIndexOffset: 990 }).addTo(map)
    } else {
      markersRef.current.depth.setLatLng([geo.lat, geo.lon])
      markersRef.current.depth.setIcon(icon)
    }
  }, [geo.lat, geo.lon, boatDepth, depthLive?.depth, depthLive?.shallow, boatCfg.draftM, boatCfg.safetyMarginM, mapReady])

  // Riquadro della profondità in basso a sinistra: sempre sotto la barca (eco, se c'è, o carta)
  const warnBelow = (boatCfg.draftM ?? 1.9) + (boatCfg.safetyMarginM ?? 1)
  const depthBox = geo.lat != null ? depthShown(depthLive, boatDepth, warnBelow, 'SOTTO LA BARCA') : { text: null, where: 'SENZA GPS' }

  // === Ancora: cerchio dell'allarme e traccia del borneggio ===
  const anchorWatch = useAppStore((s) => s.anchorWatch)
  const anchorTrail = useAppStore((s) => s.anchorTrail)
  const anchorOut =
    anchorWatch && geo.lat != null && haversine(geo.lat, geo.lon, anchorWatch.lat, anchorWatch.lon) > anchorWatch.radius
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return
    const m = markersRef.current
    if (!anchorWatch) {
      if (m.watch) map.removeLayer(m.watch)
      m.watch = null
      return
    }
    const color = anchorOut ? '#FF4545' : '#FFB020'
    if (!m.watch) {
      const trail = L.polyline([], { color: '#FFFFFF', weight: 2, opacity: 0.85, interactive: false })
      const circle = L.circle([anchorWatch.lat, anchorWatch.lon], {
        radius: anchorWatch.radius,
        weight: 2,
        dashArray: '6 4',
        interactive: false,
      })
      const icon = L.divIcon({
        className: '',
        html: '<div style="color:#FFB020;font-size:20px;line-height:20px;text-align:center;text-shadow:0 0 3px #000,0 0 6px #000">&#9875;</div>',
        iconSize: [20, 20],
        iconAnchor: [10, 10],
      })
      const pin = L.marker([anchorWatch.lat, anchorWatch.lon], { icon, interactive: false, zIndexOffset: 900 })
      m.watch = L.layerGroup([circle, trail, pin]).addTo(map)
      m.watchParts = { circle, trail, pin }
    }
    const { circle, trail, pin } = m.watchParts
    circle.setLatLng([anchorWatch.lat, anchorWatch.lon])
    circle.setRadius(anchorWatch.radius)
    circle.setStyle({ color, fillColor: color, fillOpacity: anchorOut ? 0.18 : 0.06 })
    pin.setLatLng([anchorWatch.lat, anchorWatch.lon])
    trail.setLatLngs(anchorTrail.map((p) => [p[0], p[1]]))
  }, [anchorWatch, anchorTrail, anchorOut, mapReady])

  // === Diario: inquadra la traccia scelta ===
  const fitRequest = useAppStore((s) => s.fitRequest)
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || !fitRequest?.points?.length) return
    setFollow(false)
    map.fitBounds(L.latLngBounds(fitRequest.points), { paddingTopLeft: [60, 230], paddingBottomRight: [90, 60], maxZoom: 15, animate: false })
    useAppStore.setState({ fitRequest: null })
  }, [fitRequest, mapReady, setFollow])

  // === Ricerca: la carta va sul risultato e lo segna con una spilla (toccala per toglierla) ===
  const searchPin = useRef(null)
  const pickPlace = async (picked) => {
    const map = mapRef.current
    setSearchOpen(false)
    if (!map) return
    // Zona da un avviso ai naviganti: si salva e si inquadra
    if (picked.kind === 'zone') {
      useAppStore.getState().addUserZone({ name: picked.zoneName, points: picked.points, until: picked.until || null })
      setFollow(false)
      map.fitBounds(L.latLngBounds(picked.points), { padding: [60, 60], maxZoom: 15, animate: false })
      return
    }
    // Paesi e capi cadono a terra: il punto va sul mare accanto (porto o riva)
    let r = picked
    if (picked.kind === 'place') {
      const sea = await seaPoint(picked.lat, picked.lon).catch(() => null)
      if (sea) r = { ...picked, lat: sea.lat, lon: sea.lon, name: sea.via === 'porto' ? `${picked.name} · porto` : picked.name }
    }
    setFollow(false)
    map.setView([r.lat, r.lon], Math.max(map.getZoom(), r.kind === 'place' ? 14 : 15), { animate: false })
    if (searchPin.current) map.removeLayer(searchPin.current)
    const icon = L.divIcon({
      className: '',
      html: '<svg width="30" height="40" viewBox="0 0 30 40"><path d="M15 39C15 39 28 23 28 14A13 13 0 0 0 2 14C2 23 15 39 15 39Z" fill="#FF8A00" stroke="#fff" stroke-width="2"/><circle cx="15" cy="14" r="5" fill="#fff"/></svg>',
      iconSize: [30, 40],
      iconAnchor: [15, 39],
    })
    const pin = L.marker([r.lat, r.lon], { icon, zIndexOffset: 1500, title: r.name })
      .bindTooltip(r.name, { direction: 'top', offset: [0, -36], permanent: true, className: 'search-pin-label' })
      .addTo(map)
    pin.on('click', () => {
      map.removeLayer(pin)
      if (searchPin.current === pin) searchPin.current = null
    })
    searchPin.current = pin
  }

  // === MOB marker ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!map) return
    if (markersRef.current.mob) {
      map.removeLayer(markersRef.current.mob)
      markersRef.current.mob = null
    }
    if (mob) {
      markersRef.current.mob = L.marker([mob.lat, mob.lon], {
        icon: mobMarkerEl(),
        zIndexOffset: 2000,
      })
        .bindPopup(popupHTML('UOMO A MARE', [
          { label: 'Pos', value: `${mob.lat.toFixed(4)}, ${mob.lon.toFixed(4)}`, color: '#FF5252' },
        ]))
        .addTo(map)
    }
  }, [mob, mapReady])

  // === MOB: linea rossa dalla barca alla destinazione scelta, sempre aggiornata ===
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return
    const line = markersRef.current.mobLine
    if (!mob || geo.lat == null) {
      if (line) {
        map.removeLayer(line)
        markersRef.current.mobLine = null
      }
      return
    }
    const goal = mobEst?.active ? mobEst : mob
    const pts = [[geo.lat, geo.lon], [goal.lat, goal.lon]]
    if (line) line.setLatLngs(pts)
    else markersRef.current.mobLine = L.polyline(pts, { color: '#FF5252', weight: 4, dashArray: '10 8', opacity: 0.95, interactive: false }).addTo(map)
  }, [mob, mobEst?.active, mobEst?.lat, mobEst?.lon, geo.lat, geo.lon, mapReady])

  // === MOB: stima di deriva, separata dal punto GPS che resta fisso ===
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return undefined
    if (!mob || !mobEst) return undefined
    const color = '#F5A623'
    const group = L.layerGroup([
      L.polyline([[mob.lat, mob.lon], [mobEst.lat, mobEst.lon]], { color, weight: 2, dashArray: '3 6', interactive: false }),
      L.circle([mobEst.lat, mobEst.lon], { radius: mobEst.radiusM, color, weight: 2, dashArray: '6 6', fillColor: color, fillOpacity: 0.12, interactive: false }),
      L.marker([mobEst.lat, mobEst.lon], {
        interactive: false,
        zIndexOffset: 2100,
        icon: L.divIcon({
          className: 'timone-marker',
          // Sopra il punto, per non finire sotto il marcatore MOB
          html: `<div style="width:max-content;transform:translate(-50%,-170%);white-space:nowrap;background:${color};color:#0a1620;border:2px solid #0a1620;border-radius:6px;padding:1px 6px;font:700 calc(11px * var(--fs)) var(--font-mono)">STIMA +${mobEst.minutes}'</div>`,
          iconSize: [0, 0],
        }),
      }),
    ]).addTo(map)
    return () => map.removeLayer(group)
  }, [mob, mobEst?.lat, mobEst?.lon, mobEst?.radiusM, mobEst?.minutes, mapReady])

  // Un tocco sul percorso della regata (linee o boe) apre la scheda REGATA,
  // dove si modifica o si cancella. Con uno strumento a tocco aperto (righello,
  // rotta in modifica, scelta delle boe…) il tocco passa alla carta
  const openRaceOnTap = (e) => {
    const st = useAppStore.getState()
    if (st.routeEditing || st.racePicking || st.markPicking || toolsRef.current.rulerOn || toolsRef.current.areaOn) return
    L.DomEvent.stopPropagation(e)
    st.setActiveDrawer('race')
  }
  const raceHit = (pts) => L.polyline(pts, { color: '#FFD54F', weight: 26, opacity: 0.01 }).on('click', openRaceOnTap)

  // === Percorso della regata: partenza, boe numerate e linea dalla barca ===
  // In modifica i punti si trascinano: le linee li seguono durante il gesto,
  // il percorso si salva quando si lascia il dito
  useEffect(() => {
    const map = mapRef.current
    const points = coursePoints(raceCourse)
    if (!mapReady || !map || !points.length) return undefined
    const ll = (p) => [p.lat, p.lon]
    const startLine = points[0].line
    // Il percorso fisso tra le boe: giallo pieno, bordato, ben visibile. La
    // rotta ideale (calcolata col vento) è un'altra cosa: viola tratteggiata
    const courseShadow = L.polyline(points.map(ll), { color: '#0a1620', weight: 6, opacity: 0.5, interactive: false })
    const dashed = L.polyline(points.map(ll), { color: '#FFD54F', weight: 3, opacity: 1, interactive: false })
    const lines = startLine
      ? [
          L.polyline(startLine.map(ll), { color: '#0a1620', weight: 7, opacity: 0.55, interactive: false }),
          L.polyline(startLine.map(ll), { color: '#69F0AE', weight: 4, opacity: 1, interactive: false }),
        ]
      : []

    let draft = raceCourse
    let ends = []
    let pins = []
    const refresh = (dragged) => {
      const pts = coursePoints(draft)
      dashed.setLatLngs(pts.map(ll))
      courseShadow.setLatLngs(pts.map(ll))
      if (startLine) {
        lines.forEach((l) => l.setLatLngs(pts[0].line.map(ll)))
        ends.forEach((m, i) => m !== dragged && m.setLatLng(ll(pts[0].line[i])))
      }
      pins.forEach((m, i) => m !== dragged && m.setLatLng(ll(pts[i])))
    }
    const drag = (marker, move) =>
      marker
        .on('drag', () => {
          const { lat, lng } = marker.getLatLng()
          draft = move(draft, { lat, lon: lng })
          refresh(marker)
        })
        .on('dragend', () => useAppStore.getState().setRaceCourse(draft))
    // In modifica l'icona è più grande del disegno: si prende bene col dito
    const pinIcon = (size, inner) => {
      const box = raceEditing ? 48 : size
      return L.divIcon({
        className: 'timone-marker',
        html: `<div style="width:${box}px;height:${box}px;display:flex;align-items:center;justify-content:center">${inner}</div>`,
        iconSize: [box, box],
        iconAnchor: [box / 2, box / 2],
      })
    }

    ends = (startLine || []).map((p, i) =>
      raceEditing
        ? drag(
            L.marker(ll(p), {
              draggable: true,
              zIndexOffset: 900,
              icon: pinIcon(20, '<div style="width:20px;height:20px;border-radius:50%;background:#69F0AE;border:2.5px solid #0a1620;box-shadow:0 0 0 3px #fff"></div>'),
            }),
            (course, q) => moveLineEnd(course, i, q)
          )
        : L.circleMarker(ll(p), { radius: 6, color: '#0a1620', weight: 2, fillColor: '#69F0AE', fillOpacity: 1, interactive: false })
    )
    pins = points.map((p, i) => {
      const bg = p.kind === 'start' ? '#69F0AE' : '#FFD54F'
      const ring = raceEditing || i === raceCourse.next ? '0 0 0 3px #fff,' : ''
      const marker = L.marker(ll(p), {
        draggable: raceEditing,
        bubblingMouseEvents: !raceEditing, // scegliendo le boe il tocco arriva alla carta
        zIndexOffset: 800,
        opacity: !raceEditing && i < raceCourse.next ? 0.5 : 1,
        icon: pinIcon(
          30,
          `<div style="width:30px;height:30px;border-radius:50%;background:${bg};border:2.5px solid #0a1620;color:#0a1620;display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;box-shadow:${ring}0 2px 6px rgba(0,0,0,0.5)">${p.short}</div>`
        ),
      })
      return raceEditing ? drag(marker, (course, q) => moveCoursePoint(course, i, q)) : marker.on('click', openRaceOnTap)
    })
    const hit = !raceEditing && points.length > 1 ? [raceHit(points.map(ll))] : []
    const group = L.layerGroup([...hit, courseShadow, dashed, ...lines, ...ends, ...pins]).addTo(map)
    return () => map.removeLayer(group)
  }, [raceCourse, raceEditing, mapReady])

  // Mentre si sceglie o si trascina la carta non deve correre dietro alla barca
  useEffect(() => {
    if (racePicking || markPicking) setFollow(false)
  }, [racePicking, markPicking, setFollow])

  // Primo estremo della linea di partenza, in attesa del secondo
  const raceLineFrom = racePicking?.lineFrom
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || !raceLineFrom) return undefined
    const dot = L.circleMarker([raceLineFrom.lat, raceLineFrom.lon], { radius: 7, color: '#0a1620', weight: 2, fillColor: '#69F0AE', fillOpacity: 1, interactive: false }).addTo(map)
    return () => map.removeLayer(dot)
  }, [raceLineFrom, mapReady])

  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return
    const line = markersRef.current.raceLine
    if (!raceTarget || racePreStart || geo.lat == null) {
      if (line) {
        map.removeLayer(line)
        markersRef.current.raceLine = null
      }
      return
    }
    const pts = [[geo.lat, geo.lon], [raceTarget.lat, raceTarget.lon]]
    if (line) line.setLatLngs(pts)
    else markersRef.current.raceLine = L.polyline(pts, { color: '#FFD54F', weight: 3, dashArray: '6 7', opacity: 0.95, interactive: false }).addTo(map)
  }, [raceTarget?.lat, raceTarget?.lon, racePreStart, geo.lat, geo.lon, mapReady])

  // Rotta ideale: viola tratteggiata, con un pallino dove si vira o si stramba
  // (il giallo è del percorso fisso tra le boe)
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || !raceRoute) return undefined
    const pts = raceRoute.points.map((p) => [p.lat, p.lon])
    if (!racePreStart && geo.lat != null) pts[0] = [geo.lat, geo.lon]
    const group = L.layerGroup([
      raceHit(pts),
      L.polyline(pts, { color: '#0a1620', weight: 5, opacity: 0.4, interactive: false }),
      L.polyline(pts, { color: IDEAL_COLOR, weight: 3, dashArray: '8 6', opacity: 1, interactive: false }),
      ...raceRoute.turns.map((p) => L.circleMarker([p.lat, p.lon], { radius: 5, color: '#0a1620', weight: 2, fillColor: IDEAL_COLOR, fillOpacity: 1, interactive: false })),
    ]).addTo(map)
    return () => map.removeLayer(group)
  }, [raceRoute, racePreStart, geo.lat, geo.lon, mapReady])

  // === AIS vessels ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!map) return
    const markers = markersRef.current.vessels
    const list = layers.ais ? vessels.filter((v) => v.lat != null) : []
    const seen = new Set()
    for (const v of list) {
      seen.add(v.mmsi)
      const rot = v.cog != null ? v.cog : v.hdg != null ? v.hdg : 0
      const existing = markers.get(v.mmsi)
      if (existing) {
        existing.setLatLng([v.lat, v.lon])
        existing.setIcon(vesselMarkerEl(rot))
      } else {
        const m = L.marker([v.lat, v.lon], { icon: vesselMarkerEl(rot) })
          .bindPopup(popupHTML(v.name || `MMSI ${v.mmsi}`, [
            { label: 'MMSI', value: v.mmsi, color: 'var(--color-fog)' },
            { label: 'SOG', value: `${v.sog != null ? v.sog.toFixed(1) : '--'} kn` },
            { label: 'COG', value: `${v.cog != null ? formatDeg(v.cog) : '---'}°` },
          ]))
          .addTo(map)
        markers.set(v.mmsi, m)
      }
    }
    for (const [mmsi, m] of markers) {
      if (!seen.has(mmsi)) {
        map.removeLayer(m)
        markers.delete(mmsi)
      }
    }
  }, [vessels, layers.ais, mapReady])

  // === Anchorages ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!map) return
    const markers = markersRef.current.anchorages
    const colorMap = { safe: '#5EE6C8', caution: '#F5A623', danger: '#FF5252' }
    for (const a of anchorages) {
      const color = colorMap[a.safety.level] || '#8FA0AE'
      const stateKey = `${a.safety.level}|${a.safety.reason}`
      const existing = markers.get(a.id)
      if (existing) {
        if (existing._stateKey !== stateKey) {
          existing.setIcon(anchorageMarkerEl(color))
          existing.setPopupContent(popupHTML(a.name, [
            { label: 'Regione', value: a.region, color: 'var(--color-fog)' },
            { label: 'Stato', value: a.safety.reason, color },
            { label: 'Fondale', value: `${a.depth[0]}–${a.depth[1]} m` },
            { label: 'Fondo', value: a.seabed },
          ]))
          existing._stateKey = stateKey
        }
      } else {
        const m = L.marker([a.lat, a.lon], { icon: anchorageMarkerEl(color) })
          .bindPopup(popupHTML(a.name, [
            { label: 'Regione', value: a.region, color: 'var(--color-fog)' },
            { label: 'Stato', value: a.safety.reason, color },
            { label: 'Fondale', value: `${a.depth[0]}–${a.depth[1]} m` },
            { label: 'Fondo', value: a.seabed },
          ]))
          .addTo(map)
        m._stateKey = stateKey
        markers.set(a.id, m)
      }
    }
  }, [anchorages, mapReady])

  // === Route draft (line + waypoints + leg labels) ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!map) return
    const group = layerGroupRefs.current.route
    if (!group) return
    group.clearLayers()

    const wps = route.waypoints
    if (wps.length >= 2) {
      // Shadow
      L.polyline(wps.map((w) => [w.lat, w.lon]), {
        color: '#000',
        weight: 7,
        opacity: 0.5,
      }).addTo(group)
      // Main line
      L.polyline(wps.map((w) => [w.lat, w.lon]), {
        color: '#5EE6C8',
        weight: 3,
        opacity: 0.95,
      }).addTo(group)
      // In modifica: fascia invisibile larga sopra ogni tratto, facile da
      // prendere col dito; il tap inserisce un waypoint lì (non in fondo)
      if (route.editing) {
        for (let i = 0; i < wps.length - 1; i++) {
          L.polyline([[wps[i].lat, wps[i].lon], [wps[i + 1].lat, wps[i + 1].lon]], {
            color: '#5EE6C8',
            weight: 26,
            opacity: 0.01,
          })
            .on('click', (e) => {
              L.DomEvent.stopPropagation(e)
              insertWaypoint(i, e.latlng.lat, e.latlng.lng)
            })
            .addTo(group)
        }
      } else {
        // Fuori modifica: un tocco sulla linea apre la modifica (spostare,
        // aggiungere, togliere punti o cancellare). Con un altro strumento a
        // tocco aperto il tocco passa alla carta
        L.polyline(wps.map((w) => [w.lat, w.lon]), { color: '#5EE6C8', weight: 26, opacity: 0.01 })
          .on('click', (e) => {
            const st = useAppStore.getState()
            if (st.racePicking || st.markPicking || toolsRef.current.rulerOn || toolsRef.current.areaOn) return
            L.DomEvent.stopPropagation(e)
            toggleRouteEditing()
          })
          .addTo(group)
      }
      // Leg labels (distance + bearing at midpoint)
      for (let i = 0; i < wps.length - 1; i++) {
        const a = wps[i]
        const b = wps[i + 1]
        const distNm = metersToNm(haversine(a.lat, a.lon, b.lat, b.lon))
        const brg = bearing(a.lat, a.lon, b.lat, b.lon)
        const midLat = (a.lat + b.lat) / 2
        const midLon = (a.lon + b.lon) / 2
        L.marker([midLat, midLon], {
          icon: L.divIcon({
            className: 'timone-leg-label',
            html: `${distNm.toFixed(1)}nm ${formatDeg(brg)}°`,
            iconSize: null,
          }),
          interactive: false,
          keyboard: false,
        }).addTo(group)
      }
      // Pericoli sulle tratte: rosso terra, magenta zona vietata (come sulle
      // carte nautiche), arancione fondale sotto pescaggio + margine
      const HAZARD_COLORS = { land: '#FF5252', nogo: '#E040FB', shallow: '#F5A623' }
      for (const leg of route.hazards || []) {
        for (const hz of leg?.hazards || []) {
          L.polyline(hz.path, {
            color: HAZARD_COLORS[hz.kind],
            weight: 6,
            opacity: 0.95,
            interactive: false,
          }).addTo(group)
        }
      }
    }

    // Waypoint markers: nel gruppo della rotta, che clearLayers() svuota a
    // ogni ridisegno (aggiunti alla mappa restavano quelli tolti con UNDO)
    const markers = markersRef.current.waypoints
    markers.clear()
    wps.forEach((w, i) => {
      const isActive = route.nav && route.nav.idx === i
      const m = L.marker([w.lat, w.lon], {
        icon: waypointMarkerEl(i + 1, isActive),
        draggable: route.editing,
        zIndexOffset: 500,
      })
      if (route.editing) {
        m.on('dragend', () => {
          const p = m.getLatLng()
          moveWaypoint(w.id, p.lat, p.lng)
        })
        m.on('click', (e) => {
          L.DomEvent.stopPropagation(e)
          removeWaypoint(w.id)
        })
      } else {
        m.on('click', (e) => {
          L.DomEvent.stopPropagation(e)
          setWaypointPopupId(w.id)
        })
      }
      m.addTo(group)
      markers.set(w.id, m)
    })
  }, [route.waypoints, route.editing, route.nav, route.hazards, mapReady])

  // === Route alternative options ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!map) return
    const group = layerGroupRefs.current.routeOptions
    if (!group) return
    group.clearLayers()
    if (!routeOptions || mob) return // col MOB solo la rotta verso il naufrago
    const colors = {
      fastest: '#C77DFF',
      comfortable: '#4A9EFF',
      safest: '#F5A623',
    }
    // L'opzione scelta nel suo colore; la linea piena resta la rotta tracciata
    const chosen = routeOptions[activeRouteOption]
    if (chosen?.waypoints?.length >= 2) {
      L.polyline(chosen.waypoints.map((w) => [w.lat, w.lon]), {
        color: colors[activeRouteOption] || '#8FA0AE',
        weight: 3.5,
        opacity: 0.95,
        dashArray: '8 6',
        interactive: false,
      }).addTo(group)
    }
  }, [routeOptions, activeRouteOption, mob, mapReady])

  // === Traccia in registrazione ===
  useEffect(() => {
    if (!mapReady) return
    if (!markersRef.current.trackLine) return
    markersRef.current.trackLine.setLatLngs(trackSegments.map((seg) => seg.map((p) => [p[0], p[1]])))
  }, [trackSegments, mapReady])

  // Strumenti che prendono i tocchi sulla carta (rotta, righello, zona da
  // scaricare, regata, marker): intanto parchi, ordinanze, baretti, club, zone
  // e tracce non aprono il loro riquadro, se no il punto non si mette
  const [rulerOn, setRulerOn] = useState(false)
  const [areaOn, setAreaOn] = useState(false) // poligono per la zona offline
  const tapTool = !!(route.editing || rulerOn || areaOn || racePicking || markPicking)

  // === Tracce salvate: arancio, inizio verde e fine rossa, nome al tocco ===
  useEffect(() => {
    if (!mapReady) return
    const group = layerGroupRefs.current.savedTracks
    if (!group) return
    group.clearLayers()
    for (const t of shownTracks) {
      const segs = t.segments.map((seg) => seg.map((p) => [p[0], p[1]])).filter((seg) => seg.length)
      if (!segs.length) continue
      const date = new Date(t.start).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' })
      L.polyline(segs, { color: '#FF8C1A', weight: 3, opacity: 0.9, interactive: !tapTool })
        .bindPopup(
          popupHTML(escapeHTML(tripTitle(t)), [
            { label: 'Data', value: date, color: 'var(--color-fog)' },
            { label: 'Miglia', value: `${t.stats?.distanceNm?.toFixed(1) ?? '--'} nm` },
            { label: 'Media / max', value: `${t.stats?.avgKn?.toFixed(1) ?? '--'} / ${t.stats?.maxKn?.toFixed(1) ?? '--'} kn` },
          ])
        )
        .addTo(group)
      const first = segs[0][0]
      const lastSeg = segs[segs.length - 1]
      const last = lastSeg[lastSeg.length - 1]
      L.circleMarker(first, { radius: 5, color: '#fff', weight: 2, fillColor: '#2ECC71', fillOpacity: 1, interactive: false }).addTo(group)
      L.circleMarker(last, { radius: 5, color: '#fff', weight: 2, fillColor: '#FF3B30', fillOpacity: 1, interactive: false }).addTo(group)
      // Diario: il vento dove si era, con freccia e nodi; al tocco onda, corrente e pressione
      const log = (t.diary?.log || []).filter((s) => s.wind != null && s.dir != null)
      const every = Math.ceil(log.length / 10)
      log
        .filter((_, i) => i % every === 0)
        .forEach((s) => {
          const num = (v, unit, d = 1) => (v != null ? `${v.toFixed(d).replace('.', ',')} ${unit}` : '--')
          L.marker([s.lat, s.lon], {
            interactive: !tapTool,
            icon: L.divIcon({
              className: '',
              iconSize: [44, 24],
              iconAnchor: [-6, 12],
              html: `<div style="display:flex;align-items:center;gap:2px;width:max-content;padding:2px 5px;border-radius:9px;background:rgba(10,22,32,0.82);color:#F2F2F2;font:700 11px sans-serif"><svg width="13" height="13" viewBox="-7 -7 14 14" style="transform:rotate(${s.dir + 180}deg)"><path d="M0,-6 L4,2 L1,1 L1,6 L-1,6 L-1,1 L-4,2 Z" fill="#4FC3F7"/></svg>${s.wind}</div>`,
            }),
          })
            .bindPopup(
              popupHTML(new Date(s.t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }), [
                { label: s.src === 'bordo' ? 'Vento (a bordo)' : 'Vento', value: `${s.wind} kn da ${cardinal(s.dir)}${s.gust > s.wind + 2 ? `, raffiche ${s.gust}` : ''}` },
                { label: 'Onda', value: `${num(s.wave, 'm')}${s.waveDir != null ? ` da ${cardinal(s.waveDir)}` : ''}` },
                { label: 'Corrente', value: `${num(s.cur, 'kn')}${s.cur >= 0.1 && s.curDir != null ? ` verso ${cardinal(s.curDir)}` : ''}` },
                { label: 'Pressione', value: num(s.hPa, 'hPa', 0) },
              ])
            )
            .addTo(group)
        })
    }
  }, [shownTracks, mapReady, tapTool])

  // === Aree protette e zone militari (contorni OpenStreetMap) ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!tileLayerRefs.current.protectedAreas) {
      tileLayerRefs.current.protectedAreas = new ProtectedAreasLayer({
        interactive: true,
        popup: (area, description, areas) => {
          // Divieto da un'ordinanza: il testo, la stagione e la fonte
          if (area.source) {
            const t = area.season ? ruleTiming(area) : null
            const lines = [{ label: 'Regola', value: area.note, color: 'var(--color-paper)' }]
            if (t) lines.push({ label: 'Periodo', value: `${t.season} · ${t.inSeason ? 'in vigore ora' : 'ora fuori stagione'}`, color: t.inSeason ? 'rgb(var(--rgb-warn))' : 'var(--color-fog)' })
            if (area.approx) lines.push({ label: 'Limite', value: area.approx, color: 'var(--color-fog)' })
            lines.push({
              label: 'Fonte',
              value: `<a href="${area.source.url}" target="_blank" rel="noopener" style="color:#5EE6C8">${area.source.label}${area.source.article ? `, ${area.source.article}` : ''}</a>`,
              color: 'var(--color-fog-dim)',
            })
            return popupHTML(area.name, lines)
          }
          // Regole per zona dal regolamento dell'area marina, se l'app le ha
          if (area.kind !== 'military') {
            const ctx = ampContext(area, areas)
            const html = ctx.rule && ampPopupHTML(area, ctx)
            if (html) return html
          }
          const lines = [{ label: 'Tipo', value: description, color: 'var(--color-fog)' }]
          const page = area.kind !== 'military' && ampPageFor(area, areas)
          if (page) {
            lines.push({
              label: 'Regole',
              value: `<a href="${page}" target="_blank" rel="noopener" style="color:#5EE6C8">decreti e regolamento (Ministero)</a>`,
              color: 'var(--color-fog)',
            })
          }
          lines.push({ label: 'Fonte', value: 'OpenStreetMap, indicativa: fanno fede decreti e ordinanze', color: 'var(--color-fog-dim)' })
          return popupHTML(area.name, lines)
        },
      })
    }
    const layer = tileLayerRefs.current.protectedAreas
    layer.setInteractive(!tapTool)
    if (layers.parks && !map.hasLayer(layer)) map.addLayer(layer)
    if (!layers.parks && map.hasLayer(layer)) map.removeLayer(layer)
  }, [layers.parks, mapReady, tapTool])

  // === Ordinanze recenti delle Capitanerie (interdizioni, esercitazioni) ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!tileLayerRefs.current.ordinances) tileLayerRefs.current.ordinances = new OrdinancesLayer({ interactive: true })
    const layer = tileLayerRefs.current.ordinances
    layer.setInteractive(!tapTool)
    if (layers.ordinances && !map.hasLayer(layer)) map.addLayer(layer)
    if (!layers.ordinances && map.hasLayer(layer)) map.removeLayer(layer)
  }, [layers.ordinances, mapReady, tapTool])

  // === Baretti sulla spiaggia (da zoom 14), con le mie note ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!tileLayerRefs.current.beachBars) {
      tileLayerRefs.current.beachBars = new BeachBarsLayer({
        interactive: true,
        getNote: (id) => useAppStore.getState().barNotes[id],
        setNote: (id, patch) => useAppStore.getState().setBarNote(id, patch),
      })
    }
    const layer = tileLayerRefs.current.beachBars
    layer.setInteractive(!tapTool)
    if (layers.beachBars && !map.hasLayer(layer)) map.addLayer(layer)
    if (!layers.beachBars && map.hasLayer(layer)) map.removeLayer(layer)
  }, [layers.beachBars, mapReady, tapTool])

  // === Club gemellati e con reciprocità dello YCI, col loro guidone ===
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!tileLayerRefs.current.yciClubs) tileLayerRefs.current.yciClubs = new YciClubsLayer({ interactive: true })
    const layer = tileLayerRefs.current.yciClubs
    layer.setInteractive(!tapTool)
    if (layers.yciClubs && !map.hasLayer(layer)) map.addLayer(layer)
    if (!layers.yciClubs && map.hasLayer(layer)) map.removeLayer(layer)
  }, [layers.yciClubs, mapReady, tapTool])

  // === Zone vietate inserite a mano dalla lente (avvisi ai naviganti) ===
  const userZones = useAppStore((s) => s.userZones)
  const removeUserZone = useAppStore((s) => s.removeUserZone)
  const updateUserZone = useAppStore((s) => s.updateUserZone)
  useEffect(() => {
    if (!mapReady) return undefined
    const map = mapRef.current
    // SVG, non canvas (memoria di Safari su iPad)
    const renderer = L.svg({ padding: 0.2 })
    const group = L.layerGroup().addTo(map)
    for (const z of userZones) {
      const poly = L.polygon(z.points, {
        renderer,
        color: '#FF5252',
        weight: 2.5,
        dashArray: '8 5',
        fillColor: '#FF5252',
        fillOpacity: 0.16,
        interactive: !tapTool,
      }).addTo(group)
      poly.bindTooltip(`⚠ ${z.name || 'Zona da avviso'}`, { permanent: true, direction: 'center', className: 'user-zone-label', interactive: false })
      if (tapTool) continue
      poly.bindPopup(() => {
        const el = document.createElement('div')
        el.style.cssText = 'min-width:190px;max-width:260px'
        const date = new Date(z.created).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' })
        const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
        el.innerHTML = `<div style="font-weight:600;color:var(--color-paper);font-size:calc(12px*var(--fs))">${esc(z.name || 'Zona da avviso')}</div>
          <div style="font-size:calc(11px*var(--fs));color:var(--color-fog);margin:2px 0 4px">Inserita da te il ${date} · vale come zona vietata per allarme e rotte</div>
          <div style="font-size:calc(11px*var(--fs));color:var(--color-fog);font-family:ui-monospace,monospace;line-height:1.35">${z.points
            .map(([la, lo], i) => `${String.fromCharCode(65 + i)}  ${formatCoord(la, true)}  ${formatCoord(lo, false)}`)
            .join('<br>')}</div>`
        // Scadenza: si cambia da qui, vuota = finché non la togli
        const row = document.createElement('label')
        row.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px;font-size:calc(11px*var(--fs));color:var(--color-fog)'
        row.innerHTML = '<span style="font-weight:600;color:var(--color-paper)">Valida fino al</span>'
        const input = document.createElement('input')
        input.type = 'datetime-local'
        const pad = (n) => String(n).padStart(2, '0')
        const local = (t) => {
          const d = new Date(t)
          return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
        }
        input.value = z.until ? local(z.until) : ''
        input.style.cssText = 'padding:3px 6px;border:1px solid var(--color-line, #33414d);border-radius:6px;background:transparent;color:var(--color-paper)'
        input.onchange = () => updateUserZone(z.id, { until: input.value ? new Date(input.value).getTime() : null })
        const hint = document.createElement('span')
        hint.textContent = z.until ? 'poi si toglie da sola' : 'vuoto: finché non la togli'
        row.append(input, hint)
        el.appendChild(row)
        const btn = document.createElement('button')
        btn.textContent = 'Togli la zona'
        btn.style.cssText = 'display:block;margin-top:8px;padding:6px 10px;border:1px solid #FF5252;border-radius:6px;color:#FF5252;background:transparent;font-weight:700;font-size:calc(11px*var(--fs))'
        btn.onclick = () => {
          poly.closePopup()
          removeUserZone(z.id)
        }
        el.appendChild(btn)
        return el
      })
    }
    return () => group.remove()
  }, [userZones, tapTool, mapReady, removeUserZone, updateUserZone])

  toolsRef.current = { rulerOn, areaOn } // per il tap sulla carta (gestore creato una volta)
  // CANCELLA nella barra della rotta: il primo tocco chiede conferma
  const [confirmClear, setConfirmClear] = useState(false)
  useEffect(() => {
    if (!route.editing) setConfirmClear(false)
  }, [route.editing])
  const toggleRuler = () => {
    if (!rulerOn) {
      setRouteEditing(false) // un solo strumento alla volta sui tap
      setAreaOn(false)
    }
    setRulerOn(!rulerOn)
  }
  const openAreaTool = () => {
    setRouteEditing(false)
    setRulerOn(false)
    setActiveDrawer(null)
    setAreaOn(true)
  }

  // FINE: con la rotta pronta riapre la scheda (nome e SALVA ROTTA), un altro
  // FINE esce dalla modifica. Senza almeno due punti non resta niente
  const finishRouteEditing = () => {
    const st = useAppStore.getState()
    if (st.routeDraft.waypoints.length < 2) {
      useAppStore.setState({ routeDraft: { name: '', waypoints: [] }, routeEditing: false })
    } else if (st.activeDrawer !== 'route') {
      setActiveDrawer('route')
    } else {
      setRouteEditing(false)
    }
  }

  const toggleRouteEditing = () => {
    const st = useAppStore.getState()
    if (st.routeEditing) {
      setRouteEditing(false)
      return
    }
    setRulerOn(false)
    setAreaOn(false)
    if (st.routeDraft.waypoints.length === 0) {
      // Nessuna rotta: la scheda propone da dove partire
      setActiveDrawer('route')
    } else {
      setRouteEditing(true)
    }
  }

  return (
    <div className="relative h-full w-full" style={{ minHeight: 0, minWidth: 0 }}>
      {/* className fisso: Leaflet aggiunge le sue classi (leaflet-container,
          overflow nascosto); se React lo cambiasse le cancellerebbe e la
          mappa "scivolerebbe" di lato. Il cursore a croce è in un effetto. */}
      <div
        ref={containerRef}
        className="absolute inset-0 h-full w-full"
        style={{
          touchAction: 'none',
          height: '100%',
          width: '100%',
          background: '#0a1620',
        }}
      />

      {/* Wind canvas overlay */}
      {mapReady && layers.wind && (
        <WindCanvas map={mapRef.current} field={windField} />
      )}

      {/* Current overlay */}
      {mapReady && layers.current && currentField && (
        <CurrentCanvas map={mapRef.current} field={currentField} />
      )}

      {/* Profondità, sopra la scala */}
      {mapReady && (
        <div
          className={`pointer-events-none absolute bottom-[108px] left-3 z-[800] min-w-[calc(110px*var(--fs))] rounded-md border px-2.5 py-1 ${
            depthBox.shallow ? 'border-abyss bg-danger text-abyss' : 'glass border-line text-paper'
          }`}
        >
          <div className={`text-[calc(9px*var(--fs))] font-bold tracking-widest ${depthBox.shallow ? '' : 'text-fog'}`}>
            PROFONDITÀ · {depthBox.where}
          </div>
          <div className="font-mono text-[calc(24px*var(--fs))] font-bold leading-tight tabular-nums">
            {depthBox.text ?? '--'}
            <span className="pl-1 text-[calc(12px*var(--fs))]">m</span>
          </div>
        </div>
      )}

      {/* Legenda dei colori di vento e correnti, sopra la scala e la profondità */}
      {mapReady && (layers.wind || (layers.current && currentField)) && (
        <div className="glass pointer-events-none absolute bottom-[calc(112px+58px*var(--fs))] left-3 z-[800] rounded-md px-2 py-1.5 text-[calc(10px*var(--fs))] font-semibold text-paper">
          {[
            [layers.wind, 'Vento kn', WIND_SCALE],
            [layers.current && currentField, 'Corrente kn', CURRENT_SCALE],
          ]
            .filter(([on]) => on)
            .map(([, title, scale]) => (
              <div key={title} className="flex items-center gap-1.5 py-0.5">
                <span className="w-[calc(64px*var(--fs))] text-fog">{title}</span>
                {scale.map(([, color, label]) => (
                  <span key={label} className="flex items-center gap-1 tabular-nums">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm border border-black/40" style={{ background: color }} />
                    {label}
                  </span>
                ))}
              </div>
            ))}
        </div>
      )}

      {(seaInfo.seaTemp || seaInfo.chlorophyll || frontsInfo) && (
        <div className="glass absolute bottom-24 left-1/2 z-[800] -translate-x-1/2 rounded-md px-2.5 py-1.5 text-[calc(10px*var(--fs))] text-paper">
          {Object.keys(SEA_LAYERS)
            .filter((key) => seaInfo[key])
            .map((key) =>
              seaInfo[key] === 'none' ? (
                <div key={key} className="text-warn">{SEA_LAYERS[key].title}: dati non disponibili</div>
              ) : (
                <div key={key} className="flex items-center gap-2 py-0.5">
                  <span className="text-fog">{SEA_LAYERS[key].title}</span>
                  <span className="h-2 w-24 rounded-sm" style={{ background: SEA_LAYERS[key].gradient }} />
                  <span className="tabular-nums">{seaRangeText(key, seaInfo[key])}</span>
                  <span className="text-fog tabular-nums">{new Date(`${seaInfo[key].date}T12:00:00Z`).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}</span>
                </div>
              )
            )}
          {frontsInfo === 'none' && <div className="text-warn">Fronti: dati non disponibili</div>}
          {frontsInfo && frontsInfo !== 'none' && (
            <div className="py-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-fog">Fronti</span>
                {FRONTS_LEGEND.map((f) => (
                  <span key={f.label} className="flex items-center gap-1">
                    <span className="h-2 w-3 rounded-sm" style={{ background: f.color }} />
                    {f.label}
                  </span>
                ))}
              </div>
              <div className="text-fog">
                {(view?.zoom ?? 99) < 7 ? 'Avvicinati: si vedono da circa 30 miglia di scala · ' : ''}
                {[frontsInfo.sst && `temperatura ${dayText(frontsInfo.sst)}`, frontsInfo.chl && `clorofilla ${dayText(frontsInfo.chl)}`].filter(Boolean).join(', ')}
              </div>
            </div>
          )}
        </div>
      )}

      {/* In alto a sinistra: col pannello strumenti chiuso SOG/COG e posizione
          (come nel pannello), poi stato della rete, REC e carta offline */}
      <div className="absolute left-3 top-3 z-[900] flex flex-col items-start fade-in">
        {!leftPanelOpen && (
          <FloatingHUD
            geo={geo}
            windHud={windHud}
            onWindOpen={() => setWindOpen(true)}
            onWindHide={() => useAppStore.getState().setWindHudOn(false)}
          />
        )}
        <ConnectivityIndicator
          gribAvailable={!!currentField}
          weatherAvailable={true}
        />
        {trackRec && (
          <button
            type="button"
            onClick={() => setActiveDrawer('log')}
            className={`glass mt-1.5 flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[calc(10px*var(--fs))] font-bold tracking-widest ${trackRec.paused ? 'text-warn' : 'text-danger'}`}
          >
            {/* Fermo, non lampeggia: un'animazione continua tiene lo schermo a ridisegnare per ore */}
            <span className={`inline-block h-2 w-2 rounded-full ${trackRec.paused ? 'bg-warn' : 'bg-danger'}`} />
            {trackRec.paused ? 'PAUSA' : 'REC'} {trackRec.distanceNm.toFixed(1)} nm
          </button>
        )}
        {/* L'andatura, per le ore motore: grande appena parte la traccia, poi
            una fila piccola sempre a portata, per cambiarla senza aprire il diario */}
        {trackRec?.onMode &&
          (trackRec.mode ? (
            <div className="glass mt-1.5 w-[300px] max-w-[80vw] p-1">
              <SailModeButtons mode={trackRec.mode} onMode={trackRec.onMode} compact />
            </div>
          ) : (
            <div className="glass mt-1.5 w-[300px] max-w-[80vw] p-2">
              <div className="pb-1.5 text-[calc(11px*var(--fs))] font-bold tracking-widest text-paper">COME NAVIGHI?</div>
              <SailModeButtons mode={null} onMode={trackRec.onMode} big />
            </div>
          ))}
        {timerShown(raceCourse) && (
          <button
            type="button"
            onClick={() => setActiveDrawer('race')}
            className="glass mt-1.5 flex items-center gap-1.5 rounded-full px-3 py-1 text-[calc(11px*var(--fs))] font-bold text-paper"
          >
            VIA <RaceClock startAt={raceCourse.startAt} className="text-[calc(18px*var(--fs))]" />
          </button>
        )}
        {raceInfo && (
          <button
            type="button"
            onClick={() => setActiveDrawer('race')}
            className="glass mt-1.5 flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[calc(11px*var(--fs))] font-bold tabular-nums text-paper"
          >
            <span className="text-[#FFD54F]">⚑ {raceTarget.short}</span>
            {!racePreStart && `VMG ${raceInfo.vmg != null ? raceInfo.vmg.toFixed(1).replace('.', ',') : '--'} kn · `}
            {metersToNm(raceInfo.distM).toFixed(2).replace('.', ',')} nm
          </button>
        )}
        {/* Aggiramento automatico in corso: si vede anche a pannello chiuso */}
        {(route.autoBusy || (route.autoOn && route.checkingHazards && !route.editing && route.waypoints?.length > 1)) && (
          <button
            type="button"
            onClick={() => setActiveDrawer('route')}
            className="glass mt-1.5 flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[calc(10px*var(--fs))] font-bold tracking-widest text-phos"
          >
            <RouteIcon size={12} /> {route.autoBusy ? `AGGIRO LA ROTTA ${route.autoBusy === '…' ? '' : `· ${route.autoBusy}`}` : 'CONTROLLO LA ROTTA'}
          </button>
        )}
        {offlineDl != null && (
          <button
            type="button"
            onClick={() => setActiveDrawer('route')}
            className="glass mt-1.5 flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[calc(10px*var(--fs))] font-bold tracking-widest text-phos"
          >
            <CloudDownload size={12} /> CARTA OFFLINE {offlineDl}%
          </button>
        )}
      </div>

      {searchOpen && <SearchBox onPick={pickPlace} onClose={() => setSearchOpen(false)} />}

      {/* Top-right controls; sotto, le linguette dei pannelli (non si sovrappongono) */}
      <div className="absolute right-0 top-3 z-[1000] flex flex-col items-end gap-2">
        {/* MOB in cima: stesso stile dei pulsanti, ma rosso pieno e più alto */}
        <button
          type="button"
          title="Uomo a mare"
          onClick={() => onDropMob?.()}
          className={`touch mr-3 flex h-[52px] w-11 flex-col items-center justify-center gap-0.5 rounded-lg border border-white/30 bg-[#D32F2F] text-white shadow-[0_2px_10px_rgba(211,47,47,0.45)] transition-transform active:scale-95 ${
            mob ? 'animate-pulse' : ''
          }`}
        >
          <LifeBuoy size={17} />
          <span className="text-[10px] font-extrabold leading-none tracking-wider">MOB</span>
        </button>
        {/* Soccorso (testo MAYDAY / PAN PAN, 1530) e assistenza medica (CIRM), subito
            sotto: bordo rosso, non pieno, per non confonderlo col MOB */}
        <button
          type="button"
          title="Soccorso e assistenza medica: Guardia Costiera e CIRM"
          onClick={() => setActiveDrawer(activeDrawer === 'medical' ? null : 'medical')}
          className={`touch mr-3 flex h-11 w-11 flex-col items-center justify-center gap-0.5 rounded-lg border-2 border-[#D32F2F] text-[#D32F2F] transition-transform active:scale-95 ${
            activeDrawer === 'medical' ? 'bg-[#D32F2F]/25' : 'glass'
          }`}
        >
          <Cross size={15} strokeWidth={3} />
          <span className="text-[9px] font-extrabold leading-none tracking-wider">SOS</span>
        </button>
        <div className="mr-3 flex flex-col gap-2">
        <MapButton title="Cerca località o coordinate" active={searchOpen} onClick={() => setSearchOpen(!searchOpen)}>
          <Search size={18} />
        </MapButton>
        <MapButton title="Mani bagnate: strumenti giganti" onClick={() => useAppStore.getState().setWetOn(true)}>
          <Hand size={18} />
        </MapButton>
        <MapButton title="Layer" onClick={() => setActiveDrawer('layers')}>
          <Layers size={18} />
        </MapButton>
        <MapButton title="Segui barca" active={follow} onClick={() => setFollow(!follow)}>
          <Crosshair size={18} />
        </MapButton>
        <MapButton title="Modifica rotta" active={route.editing} onClick={toggleRouteEditing}>
          <Navigation2 size={18} />
        </MapButton>
        <MapButton title="Righello" active={rulerOn} onClick={toggleRuler}>
          <Ruler size={18} />
        </MapButton>
        <MapButton title="Tema giorno (sole)" active={dayTheme} onClick={() => setDayTheme(!dayTheme)}>
          <Sun size={18} />
        </MapButton>
        <MapButton title="Modalità notte" active={nightMode} onClick={() => setNightMode(!nightMode)}>
          <Moon size={18} />
        </MapButton>
        <MapButton title="Impostazioni" onClick={() => setSettingsOpen(true)}>
          <Settings size={18} />
        </MapButton>
        </div>
        {!activeDrawer && (
          <>
            <button
              type="button"
              title="Rotta, ancore, meteo e registro"
              onClick={() => setActiveDrawer(lastDrawerRef.current)}
              className="glass mt-2 flex h-12 w-[calc(48px*var(--fs))] flex-col items-center justify-center gap-0.5 rounded-l-lg text-fog hover:text-paper transition-colors"
            >
              <Menu size={18} />
              <span className="text-[calc(9px*var(--fs))] font-bold">MENU</span>
            </button>
            <button
              type="button"
              title="I miei marker"
              onClick={() => setActiveDrawer('marks')}
              className="mt-1.5 flex h-12 w-[calc(48px*var(--fs))] flex-col items-center justify-center gap-0.5 rounded-l-lg bg-[#FF8A00] text-white shadow-lg transition-colors"
            >
              <Bookmark size={18} />
              <span className="text-[calc(9px*var(--fs))] font-bold">MARKER</span>
            </button>
            <button
              type="button"
              title="Avvistamenti di cetacei, tartarughe e squali"
              onClick={() => useAppStore.setState({ sightingPoint: null, activeDrawer: 'sightings' })}
              className="mt-1.5 flex h-12 w-[calc(48px*var(--fs))] flex-col items-center justify-center gap-0.5 rounded-l-lg bg-[#00A5B5] text-white shadow-lg transition-colors"
            >
              <span dangerouslySetInnerHTML={{ __html: DOLPHIN_BUTTON }} />
              <span className="text-[calc(9px*var(--fs))] font-bold">CETACEI</span>
            </button>
            {/* Traccia: ferma, un tocco la fa partire; partita, il tocco apre il
                Diario (pausa e stop stanno lì, così non si ferma per sbaglio) */}
            <button
              type="button"
              title={trackRec ? 'Traccia: pausa e stop nel Diario' : onTrackStart ? 'Fai partire la traccia' : 'Traccia: serve il GPS'}
              onClick={() => (!trackRec && onTrackStart ? onTrackStart() : setActiveDrawer('log'))}
              className={`mt-1.5 flex h-12 w-[calc(48px*var(--fs))] flex-col items-center justify-center gap-0.5 rounded-l-lg shadow-lg transition-colors ${
                trackRec ? (trackRec.paused ? 'bg-warn text-black' : 'bg-white text-danger') : 'bg-danger text-white'
              } ${!trackRec && !onTrackStart ? 'opacity-60' : ''}`}
            >
              {trackRec ? (
                <>
                  <span className="flex items-center gap-1 text-[calc(9px*var(--fs))] font-bold">
                    <span className={`inline-block h-2 w-2 rounded-full ${trackRec.paused ? 'bg-black' : 'bg-danger'}`} />
                    {trackRec.paused ? 'PAUSA' : 'REC'}
                  </span>
                  <span className="text-[calc(9px*var(--fs))] font-bold tabular-nums">{trackRec.distanceNm.toFixed(1)} nm</span>
                </>
              ) : (
                <>
                  <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-white bg-white/90" />
                  <span className="text-[calc(9px*var(--fs))] font-bold">TRACCIA</span>
                </>
              )}
            </button>
          </>
        )}
      </div>

      {/* Linguette a sinistra: meteo, sole e luna, vento. Aperta, la linguetta chiude */}
      <div className="absolute left-0 top-1/2 z-[950] flex -translate-y-1/2 flex-col gap-2">
        {[
          { key: 'meteo', label: 'METEO', open: leftPanelOpen, toggle: () => setLeftPanelOpen(!leftPanelOpen), title: 'il meteo' },
          { key: 'astro', label: 'SOLE · LUNA', open: astroOpen, toggle: () => setAstroOpen(!astroOpen), title: 'sole e luna' },
          { key: 'wind', label: 'VENTO', open: windOpen, toggle: () => setWindOpen(!windOpen), title: 'lo strumento del vento' },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            title={`${t.open ? 'Chiudi' : 'Apri'} ${t.title}`}
            onClick={t.toggle}
            className={`glass flex w-7 flex-col items-center justify-center gap-1 rounded-r-lg py-2 ${t.open ? 'text-paper' : 'text-phos'}`}
          >
            {t.open ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
            <span className="text-[calc(10px*var(--fs))] font-bold tracking-[0.2em]" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>
              {t.label}
            </span>
          </button>
        ))}
      </div>

      {/* Layer popover */}
      {activeDrawer === 'layers' && (
        <LayerPopover onClose={() => setActiveDrawer(null)} onDownloadArea={openAreaTool} />
      )}

      {/* Route editing banner */}
      {route.editing && (
        <div className="glass-strong absolute left-1/2 top-3 z-[950] flex -translate-x-1/2 items-center gap-3 rounded-lg px-4 py-2 slide-up">
          <span className="whitespace-nowrap text-xs font-semibold tracking-wider text-warn">
            {route.waypoints.length === 0
              ? 'TOCCA IL PUNTO DI PARTENZA'
              : route.waypoints.length === 1
                ? 'TOCCA IL PUNTO DI ARRIVO'
                : 'ROTTA · TAP SUL MARE'}
          </span>
          <span className="whitespace-nowrap text-xs font-semibold text-paper tabular">
            {route.waypoints.length} WP · {route.totalNm.toFixed(1)} nm
          </span>
          {route.waypoints.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (!confirmClear) {
                  setConfirmClear(true)
                  return
                }
                setConfirmClear(false)
                useAppStore.setState({ routeDraft: { name: '', waypoints: [] }, routeEditing: false, routeNavigating: false })
              }}
              className={`rounded-md border border-danger px-3 py-1.5 text-[calc(10px*var(--fs))] font-semibold tracking-widest touch ${
                confirmClear ? 'bg-danger text-white' : 'bg-danger/10 text-danger'
              }`}
            >
              {confirmClear ? 'SICURO? CANCELLA' : 'CANCELLA'}
            </button>
          )}
          <button
            type="button"
            onClick={finishRouteEditing}
            className="rounded-md border border-warn bg-warn/15 px-3 py-1.5 text-[calc(10px*var(--fs))] font-semibold tracking-widest text-warn touch"
          >
            FINE
          </button>
        </div>
      )}

      {areaOn && <AreaDownloadTool map={mapRef.current} onClose={() => setAreaOn(false)} />}

      {/* Scelta dei punti del percorso sulla carta */}
      {racePicking && (
        <div className="glass-strong absolute left-1/2 top-3 z-[950] flex -translate-x-1/2 items-center gap-3 rounded-lg px-4 py-2 slide-up">
          <span className="whitespace-nowrap text-xs font-semibold tracking-wider text-warn">
            {raceEditing
              ? 'TRASCINA I PUNTI SULLA CARTA'
              : racePicking === 'mark'
                ? 'TOCCA LE BOE NELL\'ORDINE'
                : racePicking === 'start'
                  ? 'TOCCA IL PUNTO DI PARTENZA'
                  : racePicking === 'line'
                    ? 'TOCCA UN ESTREMO DELLA LINEA'
                    : raceLineFrom
                      ? 'TOCCA L\'ALTRO ESTREMO'
                      : 'TOCCA LA NUOVA POSIZIONE'}
          </span>
          <button
            type="button"
            onClick={() => useAppStore.setState({ racePicking: false, activeDrawer: 'race' })}
            className="rounded-md border border-warn bg-warn/15 px-3 py-1.5 text-[calc(10px*var(--fs))] font-semibold tracking-widest text-warn touch"
          >
            {racePicking === 'mark' || raceEditing ? 'FATTO' : 'ANNULLA'}
          </button>
        </div>
      )}

      {/* Posizione di un mark sulla carta */}
      {markPicking && (
        <div className="glass-strong absolute left-1/2 top-3 z-[950] flex -translate-x-1/2 items-center gap-3 rounded-lg px-4 py-2 slide-up">
          <span className="whitespace-nowrap text-xs font-semibold tracking-wider text-warn">TOCCA IL PUNTO DEL MARKER</span>
          <button
            type="button"
            onClick={() =>
              useAppStore.setState((s) => ({
                markPicking: false,
                activeDrawer: markDrawer(s.markEdit),
                markEdit: s.markEdit?.lat == null ? null : s.markEdit, // senza posizione non c'è niente da salvare
              }))
            }
            className="rounded-md border border-warn bg-warn/15 px-3 py-1.5 text-[calc(10px*var(--fs))] font-semibold tracking-widest text-warn touch"
          >
            ANNULLA
          </button>
        </div>
      )}

      {rulerOn && (
        <RulerTool
          map={mapRef.current}
          boatPosition={geo.lat != null ? { lat: geo.lat, lon: geo.lon } : null}
          onClose={() => setRulerOn(false)}
        />
      )}

      {/* NAV banner */}
      {route.nav && !route.editing && !rulerOn && !areaOn && !mob && (
        <div
          className="glass-strong absolute z-[900] max-w-[calc(100%-24px)] -translate-x-1/2 rounded-xl px-4 py-2 slide-up"
          // Con il pannello aperto la carta a vista è stretta: si centra lì, sopra scala e legenda
          style={activeDrawer && activeDrawer !== 'layers' ? { left: 'calc((100% - 380px) / 2)', bottom: 156 } : { left: '50%', bottom: 12 }}
        >
          <div className="truncate text-center text-[calc(13px*var(--fs))] font-bold text-phos">→ {route.nav.dest.name}</div>
          <div className="flex items-baseline justify-center gap-4 whitespace-nowrap tabular-nums">
            <NavValue label="Distanza" value={route.nav.dtwNm.toFixed(1).replace('.', ',')} unit="nm" />
            <NavValue label="Rotta" value={`${formatDeg(route.nav.btw)}°`} />
            <NavValue
              label="Arrivo"
              value={new Date(route.nav.etaMs).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
            />
            <NavValue label="Manca" value={timeLeft(route.nav.etaMs - Date.now())} />
          </div>
        </div>
      )}

      {/* Profondità sotto il puntatore (mouse) */}
      <DepthHover map={mapRef.current} mapReady={mapReady} />

      {/* Long-press context menu */}
      <MapContextMenu
        map={mapRef.current}
        mapReady={mapReady}
        enabled={!route.editing && !rulerOn && !areaOn && !racePicking && !markPicking}
        onAddWaypoint={(lat, lon) => addWaypoint(lat, lon)}
        onSetDestination={(lat, lon) => useAppStore.getState().routeTo(lat, lon)}
        onAddMark={(type, lat, lon) => useAppStore.setState({ markEdit: newMark(type, { lat, lon }), activeDrawer: 'marks' })}
        onAddSighting={(lat, lon) => useAppStore.setState({ sightingPoint: { lat, lon }, markEdit: null, activeDrawer: 'sightings' })}
        onShowMeteogram={(lat, lon) => setMeteoPoint({ lat, lon })}
        boatPosition={geo.lat != null ? { lat: geo.lat, lon: geo.lon } : null}
        grib={grib}
        currentField={currentField}
        hourly={hourly}
        baro={baro}
      />

      {/* Meteogram popup */}
      {meteoPoint && (
        <MeteogramPopup
          lat={meteoPoint.lat}
          lon={meteoPoint.lon}
          onClose={() => setMeteoPoint(null)}
        />
      )}

      {/* Waypoint popup */}
      {waypointPopupId && (() => {
        const idx = route.waypoints.findIndex((w) => w.id === waypointPopupId)
        if (idx < 0) return null
        const wp = route.waypoints[idx]
        return (
          <WaypointPopup
            waypoint={wp}
            index={idx}
            total={route.waypoints.length}
            boatPosition={geo.lat != null ? { lat: geo.lat, lon: geo.lon } : null}
            onMoveUp={(id) => useAppStore.getState().moveWaypointUp(id)}
            onMoveDown={(id) => useAppStore.getState().moveWaypointDown(id)}
            onDelete={(id) => {
              useAppStore.setState((s) => ({
                routeDraft: {
                  ...s.routeDraft,
                  waypoints: s.routeDraft.waypoints.filter((w) => w.id !== id),
                },
              }))
              setWaypointPopupId(null)
            }}
            onSetActive={(i) => {
              useAppStore.setState({
                activeWaypointIdx: i,
                routeNavigating: true,
              })
              setWaypointPopupId(null)
            }}
            onClose={() => setWaypointPopupId(null)}
          />
        )
      })()}
    </div>
  )
}

// ============================================================
// Subcomponents
// ============================================================
function MapButton({ active, danger, onClick, title, children }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`glass touch flex h-11 w-11 items-center justify-center rounded-lg transition-all ${
        danger
          ? 'border-danger/40 text-danger'
          : active
            ? 'border-phos/50 text-phos shadow-[0_0_16px_rgba(94,230,200,0.3)]'
            : 'text-fog hover:text-paper'
      }`}
    >
      {children}
    </button>
  )
}

// Con la Carta TIMONE questi fondali sono già nella carta
const TIMONE_HAS = ['bathy', 'isobaths', 'shomRelief']
const TIMONE_ONLY = ['landDetail']

function LayerPopover({ onClose, onDownloadArea }) {
  const { layers, toggleLayer, baseStyle, setBaseStyle } = useAppFields('layers', 'toggleLayer', 'baseStyle', 'setBaseStyle')
  // Voci raggruppate per argomento
  const LAYER_GROUPS = [
    [
      'Fondale',
      [
        { key: 'bathy', label: 'Batimetria (colori)' },
        { key: 'isobaths', label: 'Isobate e bassi fondali' },
        { key: 'depthZones', label: 'Fasce di profondità (ancoraggio)' },
        { key: 'shomRelief', label: 'Rilievo HD Francia (Shom)' },
        { key: 'posidonia', label: 'Posidonia e fondali (Liguria)' },
      ],
    ],
    [
      'Terra',
      [{ key: 'landDetail', label: 'Strade e rilievo (carta più lenta)' }],
    ],
    [
      'Meteo',
      [
        { key: 'wind', label: 'Vettori vento (con cursore del tempo)' },
        { key: 'current', label: 'Correnti' },
        { key: 'rain', label: 'Pioggia: radar e previsione' },
      ],
    ],
    [
      'Pesca',
      [
        { key: 'seaTemp', label: 'Temperatura del mare' },
        { key: 'chlorophyll', label: 'Clorofilla' },
        { key: 'fronts', label: 'Fronti (zone più pescose)' },
      ],
    ],
    [
      'Navigazione',
      [
        { key: 'marks', label: 'I miei marker' },
        { key: 'sightings', label: 'I miei avvistamenti' },
        { key: 'seamarks', label: 'Fari e boe' },
        { key: 'beachBars', label: 'Baretti e bagni sulla spiaggia (da zoom 14)' },
        { key: 'yciClubs', label: 'Club YCI gemellati e con reciprocità' },
        { key: 'ais', label: 'Navi AIS' },
      ],
    ],
    [
      'Regole e divieti',
      [
        { key: 'parks', label: 'Aree protette e zone militari' },
        { key: 'coastBand', label: 'Fascia dalla costa (balneazione)' },
        { key: 'ordinances', label: 'Ordinanze Capitanerie (90 giorni)' },
      ],
    ],
    [
      'Offline',
      [
        { key: 'offlineZones', label: 'Zone scaricate in dettaglio (verde)' },
        { key: 'offlineZonesWide', label: 'Zone scaricate generali (azzurro)' },
      ],
    ],
  ]
  return (
    <>
      <button
        type="button"
        aria-label="Chiudi"
        onClick={onClose}
        className="absolute inset-0 z-[990] cursor-default"
      />
      {/* Scorrevole: con il testo grande e lo schermo orizzontale non sta tutto */}
      <div className="glass-strong panel-scroll absolute right-16 top-3 z-[1000] max-h-[calc(100%-24px)] w-[calc(196px*var(--fs))] max-w-[calc(100%-80px)] rounded-lg p-3 slide-up">
        <button
          type="button"
          onClick={onDownloadArea}
          className="mb-3 flex w-full items-center justify-center gap-1.5 rounded-md border border-phos bg-phos/10 py-2.5 text-[calc(10px*var(--fs))] font-semibold tracking-widest text-phos"
        >
          <CloudDownload size={13} /> SCARICA ZONA OFFLINE
        </button>
        <div className="label pb-2">Carta base</div>
        <div className="mb-3 grid grid-cols-2 gap-1">
          {[
            ['timone', 'TIMONE'],
            ['chart', 'CHIARA'],
            ['dark', 'SCURA'],
            ['satellite', 'SATELLITE'],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setBaseStyle(id)}
              className={`flex-1 rounded-md border py-2 text-[calc(10px*var(--fs))] font-semibold tracking-widest transition-all ${
                baseStyle === id
                  ? 'border-phos bg-phos/10 text-phos'
                  : 'border-line bg-surface text-fog'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {LAYER_GROUPS.filter(([, defs]) => baseStyle === 'timone' || defs.some((l) => !TIMONE_ONLY.includes(l.key))).map(([group, defs]) => (
          <div key={group}>
            <div className="label pb-1 pt-2">{group}</div>
            {defs
              .filter((l) => !(baseStyle === 'timone' && TIMONE_HAS.includes(l.key)) && (baseStyle === 'timone' || !TIMONE_ONLY.includes(l.key)))
              .map((l) => (
              <button
                key={l.key}
                type="button"
                onClick={() => toggleLayer(l.key)}
                className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-[calc(11px*var(--fs))] tracking-wide hover:bg-raised transition-colors"
              >
                <span
                  className={`flex h-4 w-4 flex-none items-center justify-center rounded border text-[calc(10px*var(--fs))] ${
                    layers[l.key] ? 'border-phos text-phos' : 'border-line text-transparent'
                  }`}
                >
                  ✓
                </span>
                <span className={layers[l.key] ? 'text-paper' : 'text-fog'}>{l.label}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}

// Gli stessi riquadri del pannello strumenti: SOG e COG grandi, posizione
// con COPIA e, a fianco, il vento in piccolo (occupa meno carta che sotto)
function FloatingHUD({ geo, windHud, onWindOpen, onWindHide }) {
  if (geo.lat == null) return null
  return (
    <div className="mb-1.5 flex items-stretch gap-1.5">
      <div className="glass w-[calc(280px*var(--fs))] max-w-[45vw] rounded-lg pt-0.5">
        <div className="flex gap-1.5 p-1.5">
          <BigValue label="SOG" value={geo.sog != null ? geo.sog.toFixed(1) : '--'} unit="kn" />
          <BigValue label="COG" value={geo.cog != null ? formatDeg(geo.cog) : '---'} unit="°" />
        </div>
        <Position geo={geo} gpsOk={!geo.error} />
      </div>
      {windHud !== undefined && <MiniWind wind={windHud} onOpen={onWindOpen} onHide={onWindHide} />}
    </div>
  )
}

/*
 * Frecce di vento e corrente: un foglio dentro un piano della carta, sopra
 * fondali e linee ma sotto simboli (600) e schede (700). Prima stava sopra
 * tutta la carta e copriva le schede dei club, dei baretti, delle ancore…
 */
function arrowPane(map, name, zIndex) {
  ensurePane(map, name, zIndex)
  return map.getPane(name)
}

function WindCanvas({ map, field }) {
  const canvasRef = useRef(null)
  useEffect(() => {
    if (!map) return undefined
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    let raf = null
    let lastW = 0
    let lastH = 0
    // Colori pieni per intensità (WIND_SCALE), visibili sul mare chiaro
    const colorFor = (speed) => scaleColor(WIND_SCALE, speed)
    const draw = () => {
      raf = null
      // Il foglio sta dentro la carta: si riallinea allo schermo a ogni disegno
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]))
      const container = map.getContainer()
      const w = container.clientWidth
      const h = container.clientHeight
      const dpr = window.devicePixelRatio || 1
      if (w !== lastW || h !== lastH) {
        canvas.width = w * dpr
        canvas.height = h * dpr
        canvas.style.width = `${w}px`
        canvas.style.height = `${h}px`
        lastW = w
        lastH = h
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      if (!field || !field.length) return
      const step = 90
      for (let px = step / 2; px < w; px += step) {
        for (let py = step / 2; py < h; py += step) {
          const ll = map.containerPointToLatLng([px, py])
          let best = null
          let bestDist = Infinity
          for (const f of field) {
            const d = (f.lat - ll.lat) ** 2 + (f.lon - ll.lng) ** 2
            if (d < bestDist) {
              bestDist = d
              best = f
            }
          }
          if (!best) continue
          const len = Math.min(34, 12 + best.speed * 1.1)
          ctx.save()
          ctx.translate(px, py)
          ctx.rotate(((best.dir + 180) * Math.PI) / 180)
          // Prima un bordo scuro, poi il colore: si stacca da qualunque fondo
          const shaft = () => {
            ctx.beginPath()
            ctx.moveTo(0, len / 2)
            ctx.lineTo(0, -len / 2 + 8)
          }
          const head = () => {
            ctx.beginPath()
            ctx.moveTo(0, -len / 2 - 1)
            ctx.lineTo(-6.5, -len / 2 + 10)
            ctx.lineTo(6.5, -len / 2 + 10)
            ctx.closePath()
          }
          ctx.globalAlpha = 0.95
          ctx.lineJoin = 'round'
          ctx.lineCap = 'round'
          ctx.strokeStyle = 'rgba(10, 22, 32, 0.75)'
          ctx.lineWidth = 5
          shaft()
          ctx.stroke()
          head()
          ctx.lineWidth = 3
          ctx.stroke()
          ctx.strokeStyle = colorFor(best.speed)
          ctx.fillStyle = colorFor(best.speed)
          ctx.lineWidth = 2.6
          shaft()
          ctx.stroke()
          head()
          ctx.fill()
          ctx.restore()
        }
      }
    }
    const schedule = () => {
      if (raf == null) raf = requestAnimationFrame(draw)
    }
    schedule()
    // Frecce in posizioni fisse sullo schermo: si ridisegnano quando la carta
    // si ferma, non a ogni fotogramma di zoom e spostamento (pesava su iPad)
    map.on('moveend zoomend resize viewreset', schedule)
    return () => {
      if (raf != null) cancelAnimationFrame(raf)
      map.off('moveend zoomend resize viewreset', schedule)
    }
  }, [map, field])
  return createPortal(<canvas ref={canvasRef} className="pointer-events-none absolute left-0 top-0" />, arrowPane(map, 'windArrowPane', 450))
}

function CurrentCanvas({ map, field }) {
  // Come le frecce del vento: a passi di un'ora nel PLAY
  const timeOffset = useAppStore((s) => (s.isPlaying ? Math.round(s.timeOffset) : Math.round(s.timeOffset * 4) / 4))
  const canvasRef = useRef(null)
  useEffect(() => {
    if (!map) return undefined
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    let raf = null
    let lastW = 0
    let lastH = 0
    const draw = () => {
      raf = null
      // Il foglio sta dentro la carta: si riallinea allo schermo a ogni disegno
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]))
      const container = map.getContainer()
      const w = container.clientWidth
      const h = container.clientHeight
      const dpr = window.devicePixelRatio || 1
      if (w !== lastW || h !== lastH) {
        canvas.width = w * dpr
        canvas.height = h * dpr
        canvas.style.width = `${w}px`
        canvas.style.height = `${h}px`
        lastW = w
        lastH = h
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      if (!field?.grid?.length) return
      const step = 120
      const now = Date.now() + timeOffset * 3600 * 1000
      // Sfalsate rispetto alle frecce del vento (griglia da 90 px)
      for (let px = step / 2 + 25; px < w; px += step) {
        for (let py = step / 2 + 25; py < h; py += step) {
          const ll = map.containerPointToLatLng([px, py])
          let best = null
          let bestDist = Infinity
          for (const f of field.grid) {
            const d = (f.lat - ll.lat) ** 2 + (f.lon - ll.lng) ** 2
            if (d < bestDist) {
              bestDist = d
              best = f
            }
          }
          if (!best) continue
          let speed = null, dir = null
          if (best.times?.length) {
            let bestI = 0, bestDiff = Infinity
            const times = timesOf(best.times) // lette una volta, non per ogni freccia
            for (let i = 0; i < times.length; i++) {
              const diff = Math.abs(times[i] - now)
              if (diff < bestDiff) { bestDiff = diff; bestI = i }
            }
            speed = best.currSpeed?.[bestI]
            dir = best.currDir?.[bestI]
          }
          if (speed == null || dir == null || speed < 0.1) continue
          // Onda con punta di freccia, nel verso in cui scorre l'acqua; più
          // lunga e più scura con la corrente più forte, velocità accanto
          const len = Math.min(64, 34 + speed * 16)
          const color = scaleColor(CURRENT_SCALE, speed)
          const wave = () => {
            ctx.beginPath()
            const y0 = len / 2
            const y1 = -len / 2 + 10
            for (let k = 0; k <= 24; k++) {
              const y = y0 + ((y1 - y0) * k) / 24
              const x = Math.sin((k / 24) * Math.PI * 3) * 5
              if (k === 0) ctx.moveTo(x, y)
              else ctx.lineTo(x, y)
            }
          }
          const head = () => {
            ctx.beginPath()
            ctx.moveTo(0, -len / 2 - 2)
            ctx.lineTo(-7.5, -len / 2 + 11)
            ctx.lineTo(7.5, -len / 2 + 11)
            ctx.closePath()
          }
          ctx.save()
          ctx.translate(px, py)
          ctx.save()
          ctx.rotate((dir * Math.PI) / 180)
          ctx.lineJoin = 'round'
          ctx.lineCap = 'round'
          ctx.strokeStyle = 'rgba(10, 22, 32, 0.75)'
          ctx.lineWidth = 6
          wave()
          ctx.stroke()
          head()
          ctx.lineWidth = 3
          ctx.stroke()
          ctx.strokeStyle = color
          ctx.fillStyle = color
          ctx.lineWidth = 3
          wave()
          ctx.stroke()
          head()
          ctx.fill()
          ctx.restore()
          // Velocità (nodi), dritta
          const label = speed.toFixed(1).replace('.', ',')
          ctx.font = 'bold 11px system-ui, sans-serif'
          ctx.lineWidth = 3
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'
          ctx.strokeText(label, 12, 4)
          ctx.fillStyle = color
          ctx.fillText(label, 12, 4)
          ctx.restore()
        }
      }
    }
    const schedule = () => {
      if (raf == null) raf = requestAnimationFrame(draw)
    }
    schedule()
    map.on('moveend zoomend resize viewreset', schedule)
    return () => {
      if (raf != null) cancelAnimationFrame(raf)
      map.off('moveend zoomend resize viewreset', schedule)
    }
  }, [map, field, timeOffset])
  return createPortal(<canvas ref={canvasRef} className="pointer-events-none absolute left-0 top-0" />, arrowPane(map, 'currentArrowPane', 455))
}
