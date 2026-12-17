import { useQuery } from '@tanstack/react-query'
import type { Lap } from '@/lib/coros/laps'
import type { GarminActivity } from '@/lib/garmin/merge'
import { ApiError, api } from '@/platform/api'

/** Suunto par l'API partenaire (OAuth côté serveur) : tout passe par /api/platform/account/suunto. */

export const SUUNTO_PREFIX = 'suunto:'
export const isSuuntoId = (labelId: string | null | undefined) => !!labelId?.startsWith(SUUNTO_PREFIX)

export type SuuntoStatus = { available: boolean; connected: boolean; lastSyncAt: string | null; error: string | null }

const OFF: SuuntoStatus = { available: false, connected: false, lastSyncAt: null, error: null }

export const SUUNTO_STATUS_KEY = ['suunto', 'status'] as const

export function useSuuntoStatus(opts: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: SUUNTO_STATUS_KEY,
    queryFn: () => api<SuuntoStatus>('/account/suunto/status').catch((e) => (e instanceof ApiError && e.status === 401 ? OFF : Promise.reject(e))),
    staleTime: 5 * 60 * 1000,
    retry: false,
    refetchInterval: opts.poll ? 2000 : false,
  })
}

export function useSuuntoConnected() {
  return useSuuntoStatus().data?.connected ?? false
}

/** Ouvre la page d'autorisation Suunto dans une nouvelle fenêtre (la fenêtre se ferme seule au retour). */
async function openAuthorize(path: string, body?: unknown) {
  const popup = window.open('', '_blank')
  try {
    const { url } = await api<{ url: string }>(path, { body: body ?? {} })
    if (popup) popup.location.href = url
    else window.location.href = url
  } catch (e) {
    popup?.close()
    throw e
  }
}

export const startSuuntoLogin = () => openAuthorize('/account/suunto/start')
export const startSuuntoOnboarding = (sessionId: string) => openAuthorize('/connect/suunto/start', { sessionId })

export function disconnectSuunto() {
  return api<{ connected: boolean }>('/account/suunto/connect', { method: 'DELETE' })
}

export function fetchSuuntoActivities(days: number) {
  return api<GarminActivity[]>(`/account/suunto/activities?days=${days}`)
}

export function fetchSuuntoLaps(labelId: string) {
  return api<Lap[]>(`/account/suunto/activities/${encodeURIComponent(labelId.replace(SUUNTO_PREFIX, ''))}/laps`)
}

export const suuntoStreamPath = (labelId: string) => `/account/suunto/activities/${encodeURIComponent(labelId.replace(SUUNTO_PREFIX, ''))}/stream`
