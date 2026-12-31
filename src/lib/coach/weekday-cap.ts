import { weekday } from './dates'
import { sessionTotals } from './metrics'
import type { Goal, SessionInput, Skeleton, Zone } from './schema'

/** Distance maximale d'une sortie du lundi au vendredi (la sortie longue et la course ne sont pas limitées). */
type CapGoal = Pick<Goal, 'maxWeekdayKm' | 'days' | 'longRunDay'>

export function weekdayCap(goal: Pick<Goal, 'maxWeekdayKm'> | null, date: string) {
  return goal?.maxWeekdayKm && weekday(date) < 5 ? goal.maxWeekdayKm : null
}

/** Deuxième sortie du week-end : pas une autre sortie longue collée à la vraie. */
const OTHER_WEEKEND_KM = 12

/** Kilomètres possibles dans une semaine en dehors de la sortie longue, ou null sans plafond. */
export function roomOutsideLongRun(goal: Partial<CapGoal>, days = goal.days) {
  const cap = goal.maxWeekdayKm
  if (!cap || !days) return null
  return days.filter((d) => d !== goal.longRunDay).reduce((a, d) => a + (d < 5 ? cap : Math.max(cap, OTHER_WEEKEND_KM)), 0)
}

/** Structure : le volume de la semaine tient dans les sorties de semaine plafonnées et la sortie longue. */
export function checkWeekdayRoom(weeks: Skeleton['weeks'], goal: CapGoal) {
  const room = roomOutsideLongRun(goal)
  if (room === null) return []
  return weeks
    .filter((w) => w.phase !== 'race' && w.targetKm > (room + w.longRunKm) * 1.05)
    .map(
      (w) =>
        `Semaine ${w.number} : ${w.targetKm} km ne tiennent pas avec des sorties de ${goal.maxWeekdayKm} km maximum en semaine (${room} km possibles hors sortie longue) et une sortie longue de ${w.longRunKm} km. Baisse targetKm à ${Math.floor(room + w.longRunKm)} km ou allonge la sortie longue si la progression le permet.`,
    )
}

/** Séances de semaine au-dessus du plafond, avec leur distance. */
export function overWeekdayCap<T extends SessionInput>(sessions: T[], goal: Pick<Goal, 'maxWeekdayKm'>, zones: Zone[]) {
  return sessions.flatMap((s) => {
    const cap = weekdayCap(goal, s.date)
    if (cap === null || s.type === 'long' || s.type === 'race' || s.type === 'strength') return []
    const km = sessionTotals({ ...s, id: '' }, zones).meters / 1000
    return km > cap + 0.3 ? [{ session: s, km, cap }] : []
  })
}

export function checkWeekdayCap(sessions: SessionInput[], goal: Pick<Goal, 'maxWeekdayKm'>, zones: Zone[], label: string) {
  return overWeekdayCap(sessions, goal, zones).map(
    ({ session, km, cap }) =>
      `${label} : la séance du ${session.date} fait ${km.toFixed(1)} km, le coureur ne peut pas dépasser ${cap} km en semaine (échauffement et retour au calme compris). Raccourcis-la et reporte le volume sur la sortie longue.`,
  )
}
