const LANES = [0, 14, 28].map((i) => `M120 ${20 + i}H280A${80 - i} ${80 - i} 0 0 1 280 ${180 - i}H120A${80 - i} ${80 - i} 0 0 1 120 ${20 + i}Z`)

/** Même écran que celui d'index.html (styles compris), pendant le chargement du code et du compte : jamais de page vide. */
export function BootScreen() {
  return (
    <div id="boot" className="on" role="status">
      <svg viewBox="0 0 400 200" aria-hidden>
        {LANES.flatMap((d) => [<path key={`l${d}`} className="lane" d={d} />, <path key={`r${d}`} className="run" pathLength={100} d={d} />])}
      </svg>
      <p>Loading your plan</p>
    </div>
  )
}
