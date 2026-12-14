import path from 'path'
import hapi from '@hapi/hapi'
import Scooter from '@hapi/scooter'

import { router } from './plugins/router.js'
import { config } from '#/config/config.js'
import { auth } from './plugins/auth.js'
import { pulse } from './plugins/pulse.js'
import { catchAll } from './common/helpers/errors.js'
import { nunjucksConfig } from '#/config/nunjucks/nunjucks.js'
import { requestTracing } from './plugins/request-tracing.js'
import { requestLogger } from './plugins/request-logger.js'
import { sessionCache } from './plugins/session-cache.js'
import { createCacheEngine } from './common/helpers/session-cache/cache-engine.js'
import { secureContext } from '@defra/hapi-secure-context'
import { contentSecurityPolicy } from './plugins/content-security-policy.js'
import { metrics } from '@defra/cdp-metrics'
import { cookieConsent } from '#/server/plugins/cookie-consent.js'
import { csrf } from '#/server/plugins/csrf.js'
import { createAttemptStore } from './plugins/auth/attempt-store.js'
import { developmentAssets } from './plugins/development-assets.js'

async function registerDevelopmentAssets(server) {
  if (config.get('isProduction') || config.get('isTest')) {
    return
  }

  const createViteServer = (await import('vite')).createServer
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'custom'
  })

  await server.register({
    plugin: developmentAssets,
    options: {
      middleware: vite.middlewares
    }
  })
}

export async function createServer() {
  const cacheResources = createCacheEngine(config.get('session.cache.engine'))

  try {
    const server = hapi.server({
      host: config.get('host'),
      port: config.get('port'),
      routes: {
        validate: {
          options: {
            abortEarly: false
          }
        },
        files: {
          relativeTo: path.resolve(config.get('root'), '.public')
        },
        security: {
          hsts: {
            maxAge: 31536000,
            includeSubDomains: true,
            preload: false
          },
          xss: 'enabled',
          noSniff: true,
          xframe: true
        }
      },
      router: {
        stripTrailingSlash: true
      },
      cache: [
        {
          name: config.get('session.cache.name'),
          engine: cacheResources.engine
        }
      ],
      state: {
        strictHeader: false
      }
    })

    server.ext('onPostStop', () => cacheResources.close())

    const attemptStore = createAttemptStore({
      redisClient: cacheResources.redisClient
    })
    server.app.oidcAttemptStore = attemptStore

    await server.register([
      requestLogger,
      requestTracing,
      metrics,
      secureContext,
      pulse,
      contentSecurityPolicy,
      sessionCache,
      nunjucksConfig,
      Scooter,
      csrf,
      cookieConsent
    ])

    await server.register(auth)
    await registerDevelopmentAssets(server)
    await server.register(router)

    server.ext('onPreResponse', catchAll)

    return server
  } catch (error) {
    try {
      await cacheResources.close()
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        'Server setup and Redis cleanup failed'
      )
    }
    throw error
  }
}
