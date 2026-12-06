import { useEffect, useRef, useState } from 'react'
import { depthHere } from '../../lib/depthHere.js'

/**
 * Profondità in un punto della carta, dalla fonte migliore (depthHere: Shom,
 * Carta TIMONE, EMODnet al largo), come il riquadro sotto la barca.
 * - Mouse (Mac): un riquadrino che segue il cursore.
 * - Tocco (iPad): un mirino esattamente sul punto toccato e il riquadro sopra,
 *   con la punta verso il mirino: sotto il dito non si vedeva quale punto
 *   fosse. Resta finché la carta non si muove o non si tocca altrove.
 *   Se il tocco apre anche una scheda (parco, ordinanza…), che sta sempre
 *   sopra il punto, il riquadro passa sotto il mirino per non coprirla.
 */
const MIN_ZOOM = 11 // più lontano i blocchi EMODnet da scaricare sarebbero troppi
const THROTTLE_MS = 80
const TOUCH_MS = 1000 // un mousemove entro un secondo da un tocco viene dal tocco (Safari)

export function formatDepth(depth) {
  return depth.toLocaleString('it-IT', { maximumFractionDigits: depth < 20 ? 1 : 0 })
}

export default function DepthHover({ map, mapReady }) {
  const [info, setInfo] = useState(null) // { x, y, text, label, touch }
  const [popupOpen, setPopupOpen] = useState(false)
  const reqRef = useRef(0)
  const lastRef = useRef(0)
  const timerRef = useRef(null)

  useEffect(() => {
    if (!map || !mapReady) return undefined
    const container = map.getContainer()
    let lastTouch = 0
    const onTouch = () => {
      lastTouch = Date.now()
    }

    const query = (e, touch) => {
      const req = ++reqRef.current
      const { lat, lng } = e.latlng
      const { clientX: x, clientY: y } = e.originalEvent
      if (touch) setInfo({ x, y, text: null, touch }) // il mirino subito, il valore appena c'è
      depthHere(lat, lng).then((d) => {
        if (req !== reqRef.current) return
        if (d) setInfo({ x, y, text: d.text, label: d.label, touch })
        else setInfo(touch ? { x, y, text: '--', label: 'nessun dato', touch } : null)
      })
    }

    const onMove = (e) => {
      // Safari non ha sourceCapabilities: il tocco si riconosce dal touchstart appena prima
      const touch = Date.now() - lastTouch < TOUCH_MS || !!e.originalEvent?.sourceCapabilities?.firesTouchEvents
      if (map.getZoom() < MIN_ZOOM) {
        reqRef.current++
        setInfo(null)
        return
      }
      clearTimeout(timerRef.current)
      if (touch) {
        query(e, true)
        return
      }
      const now = Date.now()
      if (now - lastRef.current >= THROTTLE_MS) {
        lastRef.current = now
        query(e, false)
      } else {
        timerRef.current = setTimeout(() => {
          lastRef.current = Date.now()
          query(e, false)
        }, THROTTLE_MS)
      }
    }
    const onOut = (e) => {
      // Al tocco Safari manda anche un mouseout: il mirino resta
      if (e?.type === 'mouseout' && Date.now() - lastTouch < TOUCH_MS) return
      clearTimeout(timerRef.current)
      reqRef.current++
      setInfo(null)
    }

    const onPopup = (e) => setPopupOpen(e.type === 'popupopen')

    container.addEventListener('touchstart', onTouch, { passive: true })
    map.on('mousemove', onMove)
    map.on('mouseout movestart zoomstart', onOut)
    map.on('popupopen popupclose', onPopup)
    return () => {
      clearTimeout(timerRef.current)
      container.removeEventListener('touchstart', onTouch)
      map.off('mousemove', onMove)
      map.off('mouseout movestart zoomstart', onOut)
      map.off('popupopen popupclose', onPopup)
    }
  }, [map, mapReady])

  if (!info) return null
  const value = (
    <>
      <span className="font-mono text-[calc(12px*var(--fs))] font-semibold text-paper">{info.text ?? '…'}{info.text && info.text !== '--' ? ' m' : ''}</span>
      {info.label && <span className="ml-1.5 text-[calc(9px*var(--fs))] uppercase tracking-wide text-fog">{info.label}</span>}
    </>
  )
  if (!info.touch) {
    return (
      <div className="glass pointer-events-none fixed z-[1200] rounded-md px-2 py-1" style={{ left: info.x + 14, top: info.y + 14 }}>
        {value}
      </div>
    )
  }
  // Tocco: mirino sul punto e riquadro sopra (sotto se c'è una scheda aperta),
  // con la punta che lo indica
  const pointer = (up) => (
    <div
      className={`mx-auto h-0 w-0 border-x-[6px] border-x-transparent ${
        up ? 'border-b-[7px] border-b-[rgba(18,24,30,0.85)]' : 'border-t-[7px] border-t-[rgba(18,24,30,0.85)]'
      }`}
    />
  )
  return (
    <div className="pointer-events-none fixed z-[1200]" style={{ left: info.x, top: info.y }}>
      <svg width="34" height="34" viewBox="-17 -17 34 34" className="absolute -left-[17px] -top-[17px] overflow-visible">
        <circle r="9" fill="none" stroke="#0b1620" strokeWidth="4" opacity="0.55" />
        <circle r="9" fill="none" stroke="#F2F2F2" strokeWidth="2" />
        {[
          [0, -16, 0, -11],
          [0, 11, 0, 16],
          [-16, 0, -11, 0],
          [11, 0, 16, 0],
        ].map(([x1, y1, x2, y2]) => (
          <line key={`${x1},${y1}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#F2F2F2" strokeWidth="2" strokeLinecap="round" />
        ))}
        <circle r="1.8" fill="#F2F2F2" />
      </svg>
      {popupOpen ? (
        <div className="absolute left-0 top-[22px] -translate-x-1/2 whitespace-nowrap">
          {pointer(true)}
          <div className="glass rounded-md px-2 py-1">{value}</div>
        </div>
      ) : (
        <div className="absolute bottom-[22px] left-0 -translate-x-1/2 whitespace-nowrap">
          <div className="glass rounded-md px-2 py-1">{value}</div>
          {pointer(false)}
        </div>
      )}
    </div>
  )
}
