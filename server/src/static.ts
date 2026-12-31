import { serveStatic } from '@hono/node-server/serve-static'
import type { Hono } from 'hono'
import { compress } from 'hono/compress'

/**
 * Front compilé : compressé, et gardé en cache par le navigateur. Les fichiers de /assets portent une empreinte
 * dans leur nom, donc jamais relus ; le reste (index.html, icônes, manifest) est revérifié à chaque visite.
 * À brancher après les routes /api : leurs réponses (dont le flux de Claude) ne passent pas par ici.
 */
export function serveFront(app: Hono) {
  app.use('*', compress())
  app.use('*', async (c, next) => {
    await next()
    if (c.res.status !== 200) return
    c.header('Cache-Control', c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
  })
  app.use('/assets/*', serveStatic({ root: './dist' }))
  // Fichier d'un ancien déploiement : une vraie 404, pas index.html.
  app.all('/assets/*', (c) => c.text('Not found', 404))
}
