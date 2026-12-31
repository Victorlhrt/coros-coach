import { addDays, diffDays } from './dates'
import { scaleSession } from './generate'
import { sessionTotals } from './metrics'
import type { Goal, Session, Week, Zone } from './schema'
import { weekdayCap } from './weekday-cap'

/**
 * Séance en plus, décidée au dernier moment : le coureur a un créneau de plus cette semaine. Le volume de la semaine
 * ne change pas, il est réparti sur une sortie de plus : les footings à venir et le nouveau deviennent de taille
 * proche, la sortie longue donne un peu si besoin, la qualité ne bouge pas.
 */

const MIN_KM = 4
const MAX_KM = 8
/** Taille visée : la sortie longue ne donne du volume que si les footings ne suffisent pas à l'atteindre. */
const GOOD_KM = 6
const LONG_CUT = 0.1
/** Part maximale prise à la sortie longue quand il n'y a presque plus de footing à raccourcir. */
const LONG_CUT_MAX = 0.25

const km = (s: Session, zones: Zone[]) => sessionTotals(s, zones).meters / 1000
const floorHalf = (n: number) => Math.floor(n * 2 + 1e-6) / 2

/** Copie d'une séance raccourcie de `cut` km (au plus de ce que ses blocs permettent). */
function shortened(s: Session, cut: number, zones: Zone[]) {
  const next = structuredClone(s)
  scaleSession(next, -cut, zones)
  return next
}

/** Jours libres d'une semaine, à partir d'aujourd'hui. Aucun la semaine de course ou si une séance en plus existe déjà. */
export function extraRunDays(week: Week, now: string) {
  if (week.extra || week.sessions.some((s) => s.type === 'race')) return []
  const days: string[] = []
  for (let d = week.start < now ? now : week.start; d <= week.end; d = addDays(d, 1)) {
    if (!week.sessions.some((s) => s.date === d)) days.push(d)
  }
  return days
}

/** Jour proposé : le plus éloigné des autres séances, de préférence pas la veille de la sortie longue. */
export function suggestExtraDay(week: Week, days: string[]) {
  const long = week.sessions.find((s) => s.type === 'long')
  const score = (d: string) => Math.min(7, ...week.sessions.map((s) => Math.abs(diffDays(d, s.date)))) - (long && addDays(d, 1) === long.date ? 0.5 : 0)
  return days.reduce<string | null>((best, d) => (best === null || score(d) > score(best) ? d : best), null)
}

/** Semaine avec la séance en plus à la date choisie, ou null si elle n'a pas la place d'en accueillir une. */
export function addExtraRun(week: Week, zones: Zone[], goal: Goal | null, date: string, now: string, done: Set<string>): Week | null {
  if (!extraRunDays(week, now).includes(date)) return null
  const open = (s: Session) => s.date >= now && !done.has(s.id)
  const long = week.sessions.find((s) => s.type === 'long' && open(s))
  const easy = week.sessions.filter((s) => (s.type === 'easy' || s.type === 'recovery') && open(s))

  const easyKm = easy.map((s) => km(s, zones))
  // Un footing avec accélérations ne descend pas sous une certaine distance : ses répétitions ne sont pas raccourcies.
  const easyMin = easy.map((s) => km(shortened(s, km(s, zones), zones), zones))
  const cutOf = (i: number, level: number) => Math.max(0, easyKm[i] - Math.max(level, easyMin[i]))
  /** Volume rendu par les footings ramenés à `level` km. */
  const freed = (level: number) => easy.reduce((a, _, i) => a + cutOf(i, level), 0)
  /** Niveau commun aux footings et à la séance en plus, la sortie longue donnant `cut` km. */
  const levelFor = (give: (level: number) => boolean) => {
    let lo = 0
    let hi = Math.max(MAX_KM, ...easyKm) * 2
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2
      if (give(mid)) lo = mid
      else hi = mid
    }
    return lo
  }
  // La sortie longue reste la plus longue de la semaine.
  const others = Math.max(0, ...week.sessions.filter((s) => s !== long).map((s) => km(s, zones)))
  const longKm = long ? km(long, zones) : 0
  const longMin = long ? Math.max(others, km(shortened(long, longKm, zones), zones)) : 0
  const longFree = (part: number) => Math.max(0, Math.min(longKm * part, longKm - longMin))
  const sizeWith = (cut: number) => levelFor((l) => freed(l) + cut >= l)
  /** Plus petite part de sortie longue qui donne une séance de `size` km, dans la limite `max`. */
  const cutFor = (size: number, max: number) => Math.min(max, Math.max(0, size - freed(size)))

  const cap = Math.min(MAX_KM, weekdayCap(goal, date) ?? Infinity)
  let fromLong = cutFor(Math.min(GOOD_KM, cap), longFree(LONG_CUT))
  if (sizeWith(fromLong) < MIN_KM) fromLong = cutFor(MIN_KM, longFree(LONG_CUT_MAX))
  const size = floorHalf(Math.min(cap, sizeWith(fromLong)))
  if (size < MIN_KM) return null
  fromLong = Math.min(fromLong, size)
  const level = levelFor((l) => freed(l) >= size - fromLong)

  const originals: Session[] = []
  const sessions = week.sessions.map((s) => {
    const i = easy.indexOf(s)
    const cut = s === long ? fromLong : i >= 0 ? cutOf(i, level) : 0
    if (cut < 0.05) return s
    originals.push(s)
    return shortened(s, cut, zones)
  })
  // Taille exacte : ce que les autres séances ont vraiment rendu une fois arrondies, pour garder le même total.
  const total = (list: Session[]) => list.reduce((a, s) => a + km(s, zones), 0)
  const extraKm = Math.min(cap, Math.round((total(week.sessions) - total(sessions)) * 10) / 10)
  if (extraKm < MIN_KM - 0.3) return null
  const extra: Session = {
    id: crypto.randomUUID(),
    date,
    type: 'easy',
    title: `Extra easy run ${extraKm} km`,
    description: 'One more run this week for the same total distance. Keep it fully relaxed: you should be able to talk the whole way.',
    blocks: [{ kind: 'work', target: 'distance', value: Math.round(extraKm * 1000), zone: 2, paceFast: null, paceSlow: null }],
    strengthMinutes: null,
    elevationGain: week.targetGain ? 0 : null,
  }
  return { ...week, sessions: [...sessions, extra].sort((a, b) => a.date.localeCompare(b.date)), extra: { id: extra.id, originals } }
}

/** La séance en plus peut être retirée tant qu'elle n'est pas faite. */
export const canRemoveExtraRun = (week: Week, done: Set<string>) => !!week.extra && !done.has(week.extra.id)

/** Retire la séance en plus et rend leur volume aux séances raccourcies encore à venir. */
export function removeExtraRun(week: Week, now: string, done: Set<string>): Week {
  if (!week.extra || !canRemoveExtraRun(week, done)) return week
  const { extra, ...rest } = week
  const original = new Map(extra.originals.map((s) => [s.id, s]))
  return {
    ...rest,
    sessions: week.sessions.filter((s) => s.id !== extra.id).map((s) => (s.date >= now && !done.has(s.id) ? (original.get(s.id) ?? s) : s)),
  }
}
