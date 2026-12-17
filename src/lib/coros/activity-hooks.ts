import { useQuery } from '@tanstack/react-query'
import { fetchGarminActivities, useGarminConnected } from '@/lib/garmin/client'
import { mergeActivities } from '@/lib/garmin/merge'
import { fetchSuuntoActivities, useSuuntoConnected } from '@/lib/suunto/client'
import { fetchImportedActivities, useHasImportedRuns } from '@/lib/strava/imported'
import { normalizeActivities } from './activities'
import { useCorosAuth } from './auth-store'
import { fetchRunRecords } from './data'

/**
 * Sorties COROS, Garmin et Suunto réunies (doublons retirés), puis les sorties importées de l'archive Strava
 * (gardées seulement quand aucune montre n'a la même sortie : même jour, distance à 2 % près).
 * Une source en échec n'empêche pas les autres ; si toutes échouent, l'erreur remonte.
 */
export async function loadActivities(days: number, coros: boolean, garmin: boolean, imported = false, suunto = false) {
  const [c, g, s, u] = await Promise.allSettled([
    coros ? fetchRunRecords(days) : Promise.resolve(null),
    garmin ? fetchGarminActivities(days) : Promise.resolve([]),
    imported ? fetchImportedActivities(days) : Promise.resolve([]),
    suunto ? fetchSuuntoActivities(days) : Promise.resolve([]),
  ])
  const failed = [coros && c, garmin && g, imported && s, suunto && u].filter((r) => r && r.status === 'rejected') as PromiseRejectedResult[]
  if (failed.length && failed.length === [coros, garmin, imported, suunto].filter(Boolean).length) throw failed[0].reason
  const raw = c.status === 'fulfilled' ? c.value : null
  const watches = mergeActivities(coros && raw ? normalizeActivities(raw) : [], g.status === 'fulfilled' ? g.value : [])
  const watch = mergeActivities(watches, u.status === 'fulfilled' ? u.value : [])
  const activities = mergeActivities(watch, s.status === 'fulfilled' ? s.value : [])
  return { raw, activities }
}

/** Activités course des 6 dernières semaines, rechargées à l'ouverture et au pull-to-refresh. */
export function useActivities() {
  const coros = useCorosAuth((s) => s.connected)
  const garmin = useGarminConnected()
  const suunto = useSuuntoConnected()
  const imported = useHasImportedRuns()
  return useQuery({
    queryKey: ['coros', 'activities', 42, coros, garmin, imported, suunto],
    queryFn: () => loadActivities(42, coros, garmin, imported, suunto),
    enabled: coros || garmin || imported || suunto,
    staleTime: 5 * 60 * 1000,
  })
}

/** 16 semaines d'activités (Analytics › Runs et Fitness) : plus long que l'accueil, pour l'historique et la forme. */
export function useActivityHistory() {
  const coros = useCorosAuth((s) => s.connected)
  const garmin = useGarminConnected()
  const suunto = useSuuntoConnected()
  const imported = useHasImportedRuns()
  return useQuery({
    queryKey: ['coros', 'activities', 112, coros, garmin, imported, suunto],
    queryFn: async () => (await loadActivities(112, coros, garmin, imported, suunto)).activities,
    enabled: coros || garmin || imported || suunto,
    staleTime: 10 * 60 * 1000,
  })
}
