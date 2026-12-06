/**
 * Linea dell'ora attuale, uguale in tutti i grafici del pannello strumenti:
 * piena e spessa, con l'etichetta ORA su fondo chiaro, si vede anche al sole.
 */
export default function ChartNow({ x, y1, y2 }) {
  return (
    <g pointerEvents="none">
      <line x1={x} x2={x} y1={y1} y2={y2} className="stroke-paper" strokeWidth="2.25" />
      <rect x={x - 11} y={y1 - 9} width="22" height="9" rx="2" className="fill-paper" />
      <text x={x} y={y1 - 2.3} textAnchor="middle" fontSize="7" fontWeight="bold" className="fill-abyss" letterSpacing="0.5">
        ORA
      </text>
    </g>
  )
}
