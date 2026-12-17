import { randomUUID } from 'node:crypto'

import Boom from '@hapi/boom'
import Cookie from '@hapi/cookie'
import Iron from '@hapi/iron'

import { config } from '#/config/config.js'
import {
  buildAuthorizationRequest,
  exchangeCode,
  verifyIdToken
} from './auth/oidc.js'
import { isSafeRedirect } from '../common/helpers/is-safe-redirect.js'

const authenticationFailed = 'Authentication failed'
const authenticationUnavailable = 'Authentication service unavailable'
const callbackPath = '/login/callback'
const attemptTtlMs = 10 * 60 * 1000
const randomValuePattern = /^[A-Za-z0-9_-]{43}$/
const sessionIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const OIDC_STATE_COOKIE = 'entra-oidc'

function getOidcStateCookieOptions() {
  return {
    encoding: 'iron',
    password: config.get('session.cookie.password'),
    iron: { ...Iron.defaults, ttl: attemptTtlMs, timestampSkewSec: 0 },
    path: callbackPath,
    ttl: attemptTtlMs,
    isSecure: true,
    isHttpOnly: true,
    isSameSite: 'None',
    clearInvalid: true,
    ignoreErrors: true
  }
}

function isValidOidcAttempt(attempt, state) {
  return (
    attempt &&
    typeof attempt === 'object' &&
    !Array.isArray(attempt) &&
    attempt.state === state &&
    typeof attempt.nonce === 'string' &&
    randomValuePattern.test(attempt.nonce) &&
    typeof attempt.codeVerifier === 'string' &&
    /^[A-Za-z0-9._~-]{43,128}$/.test(attempt.codeVerifier) &&
    typeof attempt.returnUrl === 'string' &&
    attempt.returnUrl.length <= 2000 &&
    isSafeRedirect(attempt.returnUrl)
  )
}

function isLocalAuthAllowed() {
  const isExplicitLocalEnvironment =
    config.get('isDevelopment') === true || config.get('isTest') === true

  return (
    isExplicitLocalEnvironment &&
    config.get('isProduction') !== true &&
    config.get('serviceVersion') === null
  )
}

function assertLocalAuthAllowed() {
  if (!isLocalAuthAllowed()) {
    throw new Error(
      'Local authentication is only available in development or tests'
    )
  }
}

const auth = {
  plugin: {
    name: 'auth',
    async register(server) {
      const provider = config.get('auth.provider')
      if (provider === 'local') {
        assertLocalAuthAllowed()
      }

      const cache = server.cache({
        cache: config.get('session.cache.name'),
        segment: 'auth-session',
        expiresIn: config.get('session.cache.ttl')
      })

      await server.register(Cookie)
      server.auth.strategy('session', 'cookie', {
        cookie: {
          name: 'auth-session',
          password: config.get('session.cookie.password'),
          path: '/',
          isSecure: config.get('session.cookie.secure'),
          isHttpOnly: true,
          isSameSite: 'Lax',
          clearInvalid: true,
          ttl: config.get('session.cookie.ttl')
        },
        redirectTo: (request) => {
          if (!['get', 'head'].includes(request.method)) {
            return false
          }

          const returnUrl = `${request.url.pathname}${request.url.search || ''}`
          if (!isSafeRedirect(returnUrl) || returnUrl === '/') {
            return '/login'
          }

          return `/login?returnUrl=${encodeURIComponent(returnUrl)}`
        },
        async validate(_request, session) {
          if (
            typeof session.sessionId !== 'string' ||
            !sessionIdPattern.test(session.sessionId)
          ) {
            return { isValid: false }
          }

          const stored = await cache.get(session.sessionId)
          if (!stored || stored.provider !== provider) {
            return { isValid: false }
          }

          if (stored.provider === 'entra' && stored.expiresAt <= Date.now()) {
            await cache.drop(session.sessionId)
            return { isValid: false }
          }

          return {
            isValid: true,
            credentials: {
              sessionId: session.sessionId,
              subject: stored.subject,
              ...(typeof stored.displayName === 'string'
                ? { displayName: stored.displayName }
                : {})
            }
          }
        }
      })
      server.auth.default('session')

      async function storeSession(request, session) {
        const sessionId = randomUUID()
        await cache.set(sessionId, session)
        request.cookieAuth.set({ sessionId })
      }

      server.decorate('server', 'authSessions', {
        async beginEntra(h, returnUrl = '/') {
          if (provider !== 'entra') {
            throw Boom.unauthorized(authenticationFailed)
          }
          if (
            !h ||
            typeof h.state !== 'function' ||
            typeof h.redirect !== 'function'
          ) {
            throw Boom.badGateway(authenticationUnavailable)
          }

          const authorization = buildAuthorizationRequest()
          h.state(
            OIDC_STATE_COOKIE,
            {
              state: authorization.state,
              nonce: authorization.nonce,
              codeVerifier: authorization.codeVerifier,
              returnUrl: isSafeRedirect(returnUrl) ? returnUrl : '/'
            },
            getOidcStateCookieOptions()
          )
          return h.redirect(authorization.url)
        },
        async createEntra(request, { code, state } = {}, h) {
          if (!h || typeof h.unstate !== 'function') {
            throw Boom.badGateway(authenticationUnavailable)
          }

          try {
            if (
              provider !== 'entra' ||
              typeof state !== 'string' ||
              !randomValuePattern.test(state)
            ) {
              throw Boom.unauthorized(authenticationFailed)
            }

            const attempt = request.state?.[OIDC_STATE_COOKIE]
            if (!isValidOidcAttempt(attempt, state)) {
              throw Boom.unauthorized(authenticationFailed)
            }

            const tokens = await exchangeCode({
              code,
              codeVerifier: attempt.codeVerifier
            })
            const claims = await verifyIdToken(tokens.id_token, {
              nonce: attempt.nonce
            })

            if (
              typeof claims.sub !== 'string' ||
              !claims.sub.trim() ||
              !Number.isFinite(claims.exp) ||
              claims.exp * 1000 <= Date.now()
            ) {
              throw Boom.unauthorized(authenticationFailed)
            }

            try {
              await storeSession(request, {
                provider: 'entra',
                subject: claims.sub,
                expiresAt: claims.exp * 1000,
                ...(typeof claims.name === 'string' && claims.name.trim()
                  ? { displayName: claims.name }
                  : {})
              })
            } catch {
              throw Boom.badGateway(authenticationUnavailable)
            }

            return isSafeRedirect(attempt.returnUrl) ? attempt.returnUrl : '/'
          } finally {
            h.unstate(OIDC_STATE_COOKIE, getOidcStateCookieOptions())
          }
        },
        async createLocal(request, subject) {
          if (provider !== 'local') {
            throw Boom.forbidden('Local authentication is disabled')
          }
          assertLocalAuthAllowed()
          if (typeof subject !== 'string' || !subject.trim()) {
            throw Boom.badRequest('A local subject is required')
          }
          await storeSession(request, {
            provider: 'local',
            subject,
            displayName: 'Fictional Development User'
          })
        },
        async clear(request) {
          const sessionId = request.auth.credentials?.sessionId
          if (sessionId) {
            await cache.drop(sessionId)
          }
          request.cookieAuth.clear()
        }
      })

      if (provider === 'entra') {
        server.state(OIDC_STATE_COOKIE, getOidcStateCookieOptions())
      }
    }
  }
}

export { auth, OIDC_STATE_COOKIE }
