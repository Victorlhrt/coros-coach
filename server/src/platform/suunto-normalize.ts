import type { GarminActivity } from './garmin-normalize.js'

/**
 * Lecture des réponses de l'API Suunto (cloudapi.suunto.com/v3/workouts), sans réseau ni base
 * (testé par scripts/check-suunto.ts). Forme tirée de la spécification OpenAPI d'apizone.suunto.com.
 * Les sorties ont la même forme que celles de Garmin (Activity de l'app + départ UTC pour le dédoublonnage).
 */

export const SUUNTO_PREFIX = 'suunto:'

type Obj = Record<string, unknown>
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/**
 * Types de sortie de course Suunto (Activities.pdf d'apizone, colonne Suunto App) → codes façon COROS de l'app :
 * 100 course, 101 tapis, 102 trail, 103 piste. La course d'orientation (60) n'est pas retenue.
 */
const RUN_TYPES: Record<number, number> = { 1: 100, 22: 102, 53: 101, 59: 103, 103: 103, 115: 102 }

export const isSuuntoRun = (activityId: unknown) => typeof activityId === 'number' && activityId in RUN_TYPES

/** Jour local de la sortie : départ UTC décalé de `timeOffsetInMinutes` (fuseau du coureur). */
function localDate(startMs: number, offsetMin: number | null) {
  return new Date(startMs + (offsetMin ?? 0) * 60_000).toISOString().slice(0, 10)
}

/**
 * Cadence Suunto (`SummaryExtension.avgCadence`, en Hz : cycles d'une jambe par seconde) → pas par minute.
 * Valeur hors de la plage d'une course : null.
 */
function cadenceSpm(o: Obj) {
  const ext = Array.isArray(o.extensions) ? (o.extensions as Obj[]).find((e) => e?.type === 'SummaryExtension') : undefined
  const hz = num(ext?.avgCadence) ?? null
  if (hz === null) return null
  const v = hz < 10 ? hz * 120 : hz
  return v >= 100 && v <= 260 ? Math.round(v) : null
}

/** `payload` de GET /v3/workouts → sorties de course, les plus récentes d'abord. */
export function normalizeSuuntoWorkouts(raw: unknown): GarminActivity[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as Obj | null)?.payload) ? ((raw as Obj).payload as unknown[]) : []
  return list
    .filter((o): o is Obj => !!o && typeof o === 'object' && !!str((o as Obj).workoutKey) && isSuuntoRun((o as Obj).activityId))
    .map((o): GarminActivity | null => {
      const startMs = num(o.startTime)
      if (!startMs) return null
      const meters = num(o.totalDistance)
      const seconds = num(o.totalTime)
      const hr = (o.hrdata ?? null) as Obj | null
      return {
        labelId: `${SUUNTO_PREFIX}${str(o.workoutKey)}`,
        sportType: RUN_TYPES[o.activityId as number],
        date: localDate(startMs, num(o.timeOffsetInMinutes)),
        name: str(o.workoutName) ?? str(o.description) ?? 'Run',
        place: null,
        meters: meters && meters > 0 ? meters : null,
        seconds: seconds && seconds > 0 ? seconds : null,
        paceSecPerKm: meters && seconds && meters > 0 ? seconds / (meters / 1000) : null,
        avgHr: num(hr?.workoutAvgHR) || num(hr?.avg) || null,
        avgCadence: cadenceSpm(o),
        startMs,
      }
    })
    .filter((a): a is GarminActivity => a !== null)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.startMs ?? 0) - (a.startMs ?? 0))
}

/** Revendication `user` (nom d'utilisateur Suunto App) d'un jeton d'accès JWT, sans vérifier la signature. */
export function suuntoUsername(token: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Obj
    return str(payload.user)
  } catch {
    return null
  }
}
