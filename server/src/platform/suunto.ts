import { createHmac, timingSafeEqual } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { config } from '../config.js'
import { requireUser, type SessionUser } from './auth.js'
import { db } from './db.js'
import { jwtExpiry, lapsFromActivityFile, streamFromActivityFile, type ActivityStream, type GarminActivity, type GarminLap } from './garmin-normalize.js'
import { SUUNTO_PREFIX, normalizeSuuntoWorkouts, suuntoUsername } from './suunto-normalize.js'

/**
 * Suunto par l'API partenaire (apizone.suunto.com) : OAuth 2 (code d'autorisation, client confidentiel),
 * jeton d'accès JWT de 24 h et refresh token, gardés côté serveur dans `wearable_connections.tokens`.
 * Lecture seule pour l'instant : liste des sorties (v3/workouts) et fichier FIT de chaque sortie (tours, FC, vitesse).
 *
 * Variables : SUUNTO_CLIENT_ID, SUUNTO_CLIENT_SECRET (profil API Zone, paramètres OAuth) et SUUNTO_SUBSCRIPTION_KEY
 * (abonnement API Zone, en-tête Ocp-Apim-Subscription-Key). Sans elles, Suunto est désactivé (503).
 * URL de retour à déclarer dans API Zone : {origin}/api/platform/connect/suunto/callback (une seule pour le parcours
 * d'onboarding et le compte : le `state` dit lequel).
 */

const OAUTH = 'https://cloudapi-oauth.suunto.com'
const API = 'https://cloudapi.suunto.com'
const TIMEOUT_MS = 15_000
const REFRESH_WINDOW_MS = 60 * 60_000
const EXPIRED_MESSAGE = 'Suunto access was revoked, connect again'

const env = () => ({
  clientId: process.env.SUUNTO_CLIENT_ID ?? '',
  clientSecret: process.env.SUUNTO_CLIENT_SECRET ?? '',
  subscriptionKey: process.env.SUUNTO_SUBSCRIPTION_KEY ?? '',
})
export const suuntoConfigured = () => {
  const e = env()
  return !!(e.clientId && e.clientSecret && e.subscriptionKey)
}
export const suuntoRedirectUrl = () => `${config.origin}/api/platform/connect/suunto/callback`

// ---------- Connexion stockée ----------

/** Contenu de `wearable_connections.tokens` pour provider = 'suunto'. */
export interface SuuntoTokens {
  kind: 'oauth'
  access_token: string
  refresh_token: string | null
  /** Expiration du jeton d'accès (epoch ms). */
  expiresAt: number
  /** Nom d'utilisateur Suunto App (revendication `user` du JWT), pour relier les notifications. */
  username: string | null
  lastSyncAt?: string | null
  error?: string | null
}

export interface SuuntoConnection {
  id: string
  user_id?: string | null
  onboarding_session_id?: string | null
  tokens: SuuntoTokens
}

export class SuuntoError extends Error {
  constructor(
    readonly status: number,
    readonly code: 'expired' | 'rate_limited' | 'unavailable' | 'not_configured' | 'not_connected' | 'not_found',
    message: string,
  ) {
    super(message)
  }
}

async function saveTokens(conn: SuuntoConnection, patch: Partial<SuuntoTokens>) {
  conn.tokens = { ...conn.tokens, ...patch }
  await db`update wearable_connections set tokens = ${db.json(conn.tokens as never)}, updated_at = now() where id = ${conn.id}`
}

export async function suuntoConnectionForUser(userId: string) {
  const [row] = await db<SuuntoConnection[]>`
    select w.id, w.user_id, w.onboarding_session_id, w.tokens from wearable_connections w
    where w.provider = 'suunto' and w.user_id = ${userId}
      and not exists (select 1 from onboarding_sessions s where s.id = w.onboarding_session_id and s.is_preview)
    order by w.updated_at desc limit 1`
  return row ?? null
}

// ---------- OAuth ----------

function authorizeUrl(state: string) {
  const q = new URLSearchParams({ response_type: 'code', client_id: env().clientId, redirect_uri: suuntoRedirectUrl(), state })
  return `${OAUTH}/oauth/authorize?${q}`
}

/** POST /oauth/token (Basic client_id:client_secret) : échange du code ou rafraîchissement. */
async function tokenRequest(params: Record<string, string>): Promise<SuuntoTokens> {
  const { clientId, clientSecret } = env()
  let res: Response
  try {
    res = await fetch(`${OAUTH}/oauth/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    throw new SuuntoError(502, 'unavailable', 'Suunto isn’t responding, try again in a moment.')
  }
  const body = (await res.json().catch(() => null)) as { access_token?: string; refresh_token?: string; expires_in?: number } | null
  if (res.status === 400 || res.status === 401) throw new SuuntoError(401, 'expired', EXPIRED_MESSAGE)
  if (!res.ok || !body?.access_token) {
    console.error('[suunto] jeton', res.status)
    throw new SuuntoError(502, 'unavailable', 'Suunto isn’t responding, try again in a moment.')
  }
  const access = body.access_token
  return {
    kind: 'oauth',
    access_token: access,
    refresh_token: body.refresh_token ?? null,
    expiresAt: jwtExpiry(access) ?? Date.now() + (body.expires_in ?? 86_400) * 1000,
    username: suuntoUsername(access),
    lastSyncAt: null,
    error: null,
  }
}

/** Jeton d'accès valide (rafraîchi une heure avant son expiration). Un refresh refusé marque la connexion en erreur. */
async function suuntoTokenFor(conn: SuuntoConnection, opts: { force?: boolean } = {}) {
  const t = conn.tokens
  if (t.error) throw new SuuntoError(401, 'expired', t.error)
  if (!opts.force && t.expiresAt - Date.now() > REFRESH_WINDOW_MS) return t.access_token
  if (!t.refresh_token) {
    await saveTokens(conn, { error: EXPIRED_MESSAGE })
    throw new SuuntoError(401, 'expired', EXPIRED_MESSAGE)
  }
  try {
    const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token })
    await saveTokens(conn, {
      access_token: fresh.access_token,
      refresh_token: fresh.refresh_token ?? t.refresh_token,
      expiresAt: fresh.expiresAt,
      username: fresh.username ?? t.username,
    })
    return fresh.access_token
  } catch (e) {
    if (e instanceof SuuntoError && e.code === 'expired') await saveTokens(conn, { error: EXPIRED_MESSAGE })
    throw e
  }
}

/** GET authentifié (Bearer + clé d'abonnement) ; un 401 force un seul rafraîchissement, 429 / 5xx retentés une fois. */
async function suuntoGet(conn: SuuntoConnection, path: string, accept = 'application/json'): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const token = await suuntoTokenFor(conn, { force: attempt > 0 })
    let res: Response
    try {
      res = await fetch(API + path, {
        headers: { Accept: accept, Authorization: `Bearer ${token}`, 'Ocp-Apim-Subscription-Key': env().subscriptionKey },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      throw new SuuntoError(502, 'unavailable', 'Suunto isn’t responding, try again in a moment.')
    }
    if (res.ok) return res
    if (res.status === 401 && attempt === 0) continue
    if (res.status === 401) {
      await saveTokens(conn, { error: EXPIRED_MESSAGE })
      throw new SuuntoError(401, 'expired', EXPIRED_MESSAGE)
    }
    if ((res.status === 429 || res.status >= 500) && attempt === 0) {
      const wait = Math.min(5, Number(res.headers.get('retry-after')) || 1)
      await new Promise((r) => setTimeout(r, wait * 1000))
      continue
    }
    if (res.status === 404) throw new SuuntoError(404, 'not_found', 'Workout not found on Suunto.')
    if (res.status === 429) throw new SuuntoError(429, 'rate_limited', 'Suunto is limiting requests, try again in a few minutes.')
    console.error('[suunto] GET', path.split('?')[0], res.status)
    throw new SuuntoError(502, 'unavailable', 'Suunto isn’t responding, try again in a moment.')
  }
}

// ---------- Lectures ----------

const PAGE = 100
const MAX_PAGES = 10
const isoDay = (d: Date) => d.toISOString().slice(0, 10)

/** Sorties de course des `days` derniers jours, normalisées comme les activités COROS / Garmin de l'app. */
export async function fetchSuuntoRuns(conn: SuuntoConnection, days: number): Promise<GarminActivity[]> {
  const until = Date.now() + 86_400_000
  const since = Date.now() - Math.max(1, days) * 86_400_000
  const raw: unknown[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ since: String(since), until: String(until), limit: String(PAGE), offset: String(page * PAGE) })
    const res = await suuntoGet(conn, `/v3/workouts?${q}`)
    const body = (await res.json().catch(() => null)) as { payload?: unknown } | null
    const items = Array.isArray(body?.payload) ? body.payload : []
    raw.push(...items)
    if (items.length < PAGE) break
  }
  const runs = normalizeSuuntoWorkouts(raw)
  await saveTokens(conn, { lastSyncAt: new Date().toISOString() }).catch(() => undefined)
  return runs
}

const KEY = /^[0-9a-f]{24}$/i

async function fetchSuuntoFit(conn: SuuntoConnection, workoutKey: string): Promise<Uint8Array | null> {
  const key = workoutKey.replace(SUUNTO_PREFIX, '')
  if (!KEY.test(key)) throw new SuuntoError(400, 'not_found', 'Invalid workout')
  const res = await suuntoGet(conn, `/v3/workouts/${key}/fit`, 'application/octet-stream')
  const bytes = new Uint8Array(await res.arrayBuffer())
  return bytes.byteLength > 25 * 1024 * 1024 ? null : bytes
}

export async function fetchSuuntoLaps(conn: SuuntoConnection, workoutKey: string): Promise<GarminLap[]> {
  const bytes = await fetchSuuntoFit(conn, workoutKey)
  return bytes ? lapsFromActivityFile(bytes) : []
}

export async function fetchSuuntoStream(conn: SuuntoConnection, workoutKey: string): Promise<ActivityStream | null> {
  const bytes = await fetchSuuntoFit(conn, workoutKey)
  return bytes ? streamFromActivityFile(bytes) : null
}

// ---------- Routes ----------

function fail(c: Context, e: unknown) {
  // 409 plutôt que 401 pour un accès révoqué : côté app, 401 veut dire « session plateforme absente ».
  if (e instanceof SuuntoError) return c.json({ error: e.message, code: e.code }, (e.code === 'expired' ? 409 : e.status) as 400)
  console.error('[suunto]', e)
  return c.json({ error: 'Something went wrong with Suunto, try again in a moment.' }, 500)
}

function status(conn: SuuntoConnection | null) {
  const available = suuntoConfigured()
  if (!conn) return { available, connected: false, lastSyncAt: null, error: null }
  const t = conn.tokens
  return { available, connected: !t.error, lastSyncAt: t.lastSyncAt ?? null, error: t.error ?? null }
}

const cache = new Map<string, { at: number; days: number; runs: GarminActivity[] }>()
const CACHE_MS = 5 * 60_000
const lapsCache = new Map<string, GarminLap[]>()
const streamCache = new Map<string, ActivityStream | null>()

/** Nouvelle sortie annoncée par Suunto : la liste du coureur est relue à la prochaine demande. */
async function forgetUsername(username: string) {
  const rows = await db<{ user_id: string | null }[]>`
    select user_id from wearable_connections where provider = 'suunto' and tokens->>'username' = ${username}`
  for (const r of rows) if (r.user_id) cache.delete(r.user_id)
}

// /api/platform/account/suunto

export const suuntoAccountRoutes = new Hono<{ Variables: { user: SessionUser } }>()
suuntoAccountRoutes.use('*', requireUser)

suuntoAccountRoutes.get('/status', async (c) => c.json(status(await suuntoConnectionForUser(c.get('user').id))))

/** Démarre la connexion depuis les réglages : URL d'autorisation Suunto, à ouvrir dans une nouvelle fenêtre. */
suuntoAccountRoutes.post('/start', async (c) => {
  if (!suuntoConfigured()) return c.json({ error: 'Suunto isn’t available right now.', code: 'not_configured' }, 503)
  const state = crypto.randomUUID()
  await db`insert into oauth_pending (state, provider, user_id) values (${state}, 'suunto', ${c.get('user').id})`
  return c.json({ url: authorizeUrl(state) })
})

suuntoAccountRoutes.delete('/connect', async (c) => {
  const userId = c.get('user').id
  const conn = await suuntoConnectionForUser(userId)
  if (conn && !conn.tokens.error) {
    // Révocation côté Suunto, au mieux : la connexion est retirée ici dans tous les cas.
    try {
      const token = await suuntoTokenFor(conn)
      await fetch(`${OAUTH}/oauth/deauthorize?client_id=${encodeURIComponent(env().clientId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (e) {
      console.error('[suunto] révocation', e instanceof Error ? e.message : e)
    }
  }
  await db`delete from wearable_connections where provider = 'suunto' and user_id = ${userId}`
  cache.delete(userId)
  return c.json({ connected: false })
})

suuntoAccountRoutes.get('/activities', async (c) => {
  const userId = c.get('user').id
  const days = Math.min(366, Math.max(1, Math.floor(Number(c.req.query('days') ?? 112)) || 112))
  const from = isoDay(new Date(Date.now() - days * 86_400_000))
  const hit = cache.get(userId)
  if (hit && Date.now() - hit.at < CACHE_MS && hit.days >= days) return c.json(hit.runs.filter((r) => r.date >= from))
  const conn = await suuntoConnectionForUser(userId)
  if (!conn) return c.json({ error: 'Suunto isn’t connected.', code: 'not_connected' }, 404)
  try {
    const runs = await fetchSuuntoRuns(conn, days)
    cache.set(userId, { at: Date.now(), days, runs })
    return c.json(runs)
  } catch (e) {
    return fail(c, e)
  }
})

suuntoAccountRoutes.get('/activities/:id/laps', async (c) => {
  const userId = c.get('user').id
  const id = c.req.param('id').replace(SUUNTO_PREFIX, '')
  const key = `${userId}:${id}`
  const hit = lapsCache.get(key)
  if (hit) return c.json(hit)
  const conn = await suuntoConnectionForUser(userId)
  if (!conn) return c.json({ error: 'Suunto isn’t connected.', code: 'not_connected' }, 404)
  try {
    const laps = await fetchSuuntoLaps(conn, id)
    if (lapsCache.size > 2000) lapsCache.clear()
    lapsCache.set(key, laps)
    return c.json(laps)
  } catch (e) {
    return fail(c, e)
  }
})

suuntoAccountRoutes.get('/activities/:id/stream', async (c) => {
  const userId = c.get('user').id
  const id = c.req.param('id').replace(SUUNTO_PREFIX, '')
  const key = `${userId}:${id}`
  if (streamCache.has(key)) return c.json(streamCache.get(key) ?? null)
  const conn = await suuntoConnectionForUser(userId)
  if (!conn) return c.json({ error: 'Suunto isn’t connected.', code: 'not_connected' }, 404)
  try {
    const stream = await fetchSuuntoStream(conn, id)
    if (streamCache.size > 500) streamCache.clear()
    streamCache.set(key, stream)
    return c.json(stream)
  } catch (e) {
    return fail(c, e)
  }
})

// /api/platform/connect/suunto : onboarding (sans compte), retour OAuth commun, notifications.

export const suuntoConnectRoutes = new Hono()

suuntoConnectRoutes.get('/available', (c) => c.json({ available: suuntoConfigured() }))

suuntoConnectRoutes.post('/start', async (c) => {
  if (!suuntoConfigured()) return c.json({ error: 'Suunto isn’t available right now.', code: 'not_configured' }, 503)
  const body = (await c.req.json().catch(() => null)) as { sessionId?: string } | null
  const sessionId = body?.sessionId
  if (!sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId)) return c.json({ error: 'Missing onboarding session' }, 400)
  const [session] = await db`select 1 from onboarding_sessions where id = ${sessionId} and completed_at is null`
  if (!session) return c.json({ error: 'Onboarding session not found or already finished' }, 404)
  const state = crypto.randomUUID()
  await db`insert into oauth_pending (state, provider, onboarding_session_id) values (${state}, 'suunto', ${sessionId})`
  return c.json({ url: authorizeUrl(state) })
})

const page = (title: string, text: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#fafafa;font:15px/1.5 Inter,system-ui,sans-serif;text-align:center;padding:24px}p{color:#a1a1a1;max-width:340px}</style></head>
<body><div><h1 style="font-size:20px;font-weight:600">${title}</h1><p>${text}</p></div><script>setTimeout(function(){window.close()},1200)</script></body></html>`

/** Retour de Suunto : échange du code, connexion rattachée au parcours d'onboarding ou au compte. */
suuntoConnectRoutes.get('/callback', async (c) => {
  const state = c.req.query('state') ?? ''
  const code = c.req.query('code')
  const [pending] = await db<{ onboarding_session_id: string | null; user_id: string | null }[]>`
    delete from oauth_pending where state = ${state} and provider = 'suunto' returning onboarding_session_id, user_id`
  if (!pending || !code) return c.html(page('Connection interrupted', 'Go back to Raice.run and start the Suunto connection again.'), 400)
  let tokens: SuuntoTokens
  try {
    tokens = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: suuntoRedirectUrl() })
  } catch (e) {
    console.error('[suunto] échange du code', e instanceof Error ? e.message : e)
    return c.html(page('Connection declined', 'Suunto didn’t approve the connection. Go back to Raice.run to try again.'), 502)
  }
  if (pending.user_id) {
    // Depuis les réglages : une seule connexion Suunto par compte, la nouvelle remplace l'ancienne.
    await db.begin(async (tx) => {
      await tx`delete from wearable_connections where provider = 'suunto' and user_id = ${pending.user_id}`
      await tx`insert into wearable_connections (provider, user_id, tokens) values ('suunto', ${pending.user_id}, ${tx.json(tokens as never)})`
    })
    cache.delete(pending.user_id)
  } else {
    // Aperçu admin : la connexion reste sur le parcours de test, jamais rattachée au compte de l'admin.
    const [session] = await db<{ user_id: string | null; is_preview: boolean }[]>`
      select user_id, is_preview from onboarding_sessions where id = ${pending.onboarding_session_id}`
    const userId = session && !session.is_preview ? session.user_id : null
    await db`
      insert into wearable_connections (provider, onboarding_session_id, user_id, tokens)
      values ('suunto', ${pending.onboarding_session_id}, ${userId}, ${db.json(tokens as never)})
      on conflict (provider, onboarding_session_id) do update set tokens = excluded.tokens, updated_at = now()`
  }
  return c.html(page('Suunto connected', 'You can close this window and go back to Raice.run.'))
})

/** Signature `X-HMAC-SHA256-Signature` (HMAC SHA-256 du corps, clé = secret de notification), en hex ou base64. */
function validSignature(body: string, header: string | undefined) {
  const secret = process.env.SUUNTO_NOTIFICATION_SECRET ?? ''
  if (!secret) return true
  if (!header) return false
  const mac = createHmac('sha256', secret).update(body).digest()
  const given = header.trim().replace(/^sha256=/i, '')
  return [mac.toString('hex'), mac.toString('base64')].some((v) => v.length === given.length && timingSafeEqual(Buffer.from(v), Buffer.from(given)))
}

/**
 * Notification de Suunto à chaque nouvelle sortie (JSON `{ type: 'WORKOUT_CREATED', username, workout }`, ou ancien
 * format formulaire `workoutid=…&username=…`). Signée si SUUNTO_NOTIFICATION_SECRET est défini. Elle ne fait
 * qu'invalider le cache du coureur. Suunto attend un 2xx en moins de 2 s.
 */
suuntoConnectRoutes.post('/webhook', async (c) => {
  const raw = await c.req.text().catch(() => '')
  if (!validSignature(raw, c.req.header('x-hmac-sha256-signature'))) {
    console.warn('[suunto] notification à la signature invalide')
    return c.body(null, 401)
  }
  let username = ''
  try {
    username = String((JSON.parse(raw) as { username?: unknown }).username ?? '')
  } catch {
    username = new URLSearchParams(raw).get('username') ?? ''
  }
  if (username) void forgetUsername(username).catch(() => undefined)
  return c.body(null, 200)
})
