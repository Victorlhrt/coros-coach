import { api, type Me } from './api'

/** Lancés dès l'ouverture, pendant que le reste du code se télécharge : tout arrive en parallèle au lieu de se suivre. */
let me: Promise<Me | null> | null = null

const fetchMe = () => api<{ user: Me | null }>('/auth/me').then((r) => r.user)

export function preloadFor(path: string) {
  if (path === '/') void import('./pages/LandingPage').catch(() => undefined)
  if (!path.startsWith('/account')) return
  void import('./runner/RunnerApp').catch(() => undefined)
  me = fetchMe()
  me.catch(() => undefined)
}

/** Compte connecté : la réponse demandée à l'ouverture la première fois, une nouvelle requête ensuite. */
export function loadMe() {
  const early = me
  me = null
  return early ?? fetchMe()
}
