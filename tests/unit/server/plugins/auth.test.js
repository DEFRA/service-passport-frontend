import { generateKeyPairSync, randomUUID } from 'node:crypto'

import { Engine as CatboxMemory } from '@hapi/catbox-memory'
import Hapi from '@hapi/hapi'
import Jwt from '@hapi/jwt'
import { vi } from 'vitest'

import { config } from '#/config/config.js'
import { auth } from '#/server/plugins/auth.js'
import { createAttemptStore } from '#/server/plugins/auth/attempt-store.js'

const { getSigningKey, createJwks } = vi.hoisted(() => {
  const getSigningKey = vi.fn()
  return {
    getSigningKey,
    createJwks: vi.fn(() => ({ getSigningKey }))
  }
})

vi.mock('jwks-rsa', () => ({ default: createJwks }))

const entra = {
  tenantId: 'fictional-tenant',
  clientId: 'fictional-client',
  clientAuth: 'secret',
  clientSecret: 'fictional-client-secret',
  redirectHost: 'https://service.example.test',
  authorityHost: 'https://authority.example.test'
}

const nonce = 'fictional-nonce'
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' })

function makeToken(overrides = {}, privateKey = keys.privateKey) {
  return Jwt.token.generate(
    {
      iss: `${entra.authorityHost}/${entra.tenantId}/v2.0`,
      aud: entra.clientId,
      sub: 'fictional-subject',
      name: 'Fictional User',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      ...overrides
    },
    { key: privateKey, algorithm: 'RS256' },
    { header: { kid: 'fictional-key' } }
  )
}

function cookieFrom(response) {
  return getCookie(response, (cookie) => cookie.startsWith('auth-session='))
}

function getCookies(response) {
  const setCookies = response.headers['set-cookie'] ?? []
  return Array.isArray(setCookies) ? setCookies : [setCookies]
}

function getCookie(response, predicate = () => true) {
  const cookie = getCookies(response).find(predicate)
  return cookie?.split(';')[0]
}

describe('authentication plugin', () => {
  let server
  let authCache
  let fetchMock

  async function createServer(provider, overrides = {}, cacheTtl = 60000) {
    const originalGet = config.get.bind(config)
    const settings = {
      'auth.provider': provider,
      'auth.entra': entra,
      'auth.entra.clientAuth': 'secret',
      'auth.entra.clientSecret': 'fictional-client-secret',
      'session.cache.engine': 'memory',
      'session.cache.name': 'auth-test',
      'session.cache.ttl': cacheTtl,
      'session.cookie.password':
        'fictional-cookie-password-at-least-32-characters',
      'session.cookie.secure': false,
      'session.cookie.ttl': 60000,
      isDevelopment: false,
      isProduction: false,
      isTest: true,
      serviceVersion: null,
      ...overrides
    }

    vi.spyOn(config, 'get').mockImplementation((key) =>
      Object.hasOwn(settings, key) ? settings[key] : originalGet(key)
    )

    authCache = new CatboxMemory()
    server = Hapi.server({
      cache: [{ name: 'auth-test', engine: authCache }]
    })
    server.app.oidcAttemptStore =
      provider === 'entra' ? createAttemptStore() : {}

    try {
      await server.register(auth)
    } catch (error) {
      server = undefined
      throw error
    }

    server.route([
      {
        method: 'GET',
        path: '/protected',
        options: { auth: 'session' },
        handler: (request) => ({
          credentials: request.auth.credentials,
          cookie: request.state['auth-session']
        })
      },
      {
        method: 'POST',
        path: '/local',
        options: { auth: false },
        handler: async (request, h) => {
          await server.authSessions.createLocal(request, 'fictional-subject')
          return h.response().code(204)
        }
      },
      {
        method: 'GET',
        path: '/missing',
        options: { auth: false },
        handler: (request, h) => {
          request.cookieAuth.set({ sessionId: randomUUID() })
          return h.response().code(204)
        }
      },
      {
        method: 'POST',
        path: '/logout',
        options: { auth: 'session' },
        handler: async (request, h) => {
          await server.authSessions.clear(request)
          return h.response().code(204)
        }
      }
    ])

    if (provider === 'entra') {
      server.route({
        method: 'GET',
        path: '/test/entra-start',
        options: { auth: false },
        handler: (_request, h) => server.authSessions.beginEntra(h)
      })
      server.route({
        method: 'POST',
        path: '/login/callback',
        options: { auth: false },
        handler: async (request, h) => {
          await server.authSessions.createEntra(request, request.payload, h)
          return h.response().code(204)
        }
      })
    }

    await server.initialize()
  }

  async function startEntra() {
    let attempt
    const attemptStore = server.app.oidcAttemptStore
    const storeAttempt = attemptStore.storeAttempt.bind(attemptStore)
    const storeSpy = vi
      .spyOn(attemptStore, 'storeAttempt')
      .mockImplementation((state, value) => {
        attempt = value
        return storeAttempt(state, value)
      })

    const response = await server.inject('/test/entra-start')
    storeSpy.mockRestore()
    const state = new URL(response.headers.location).searchParams.get('state')
    const cookie = getCookie(
      response,
      (value) => value.startsWith('oidc-') || value.startsWith('__Host-oidc-')
    )

    fetchMock.mockResolvedValue(
      Response.json({
        id_token: makeToken({ nonce: attempt.nonce }),
        access_token: 'fictional-access-token',
        refresh_token: 'fictional-refresh-token',
        token_type: 'Bearer',
        expires_in: 300
      })
    )

    return { state, cookie, attempt, response }
  }

  async function completeEntra(
    state,
    cookie,
    { code = 'fictional-code', headers = {} } = {}
  ) {
    const payload = new URLSearchParams({
      state,
      code
    })
    return server.inject({
      method: 'POST',
      url: '/login/callback',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(cookie ? { cookie } : {}),
        ...headers
      },
      payload: payload.toString()
    })
  }

  beforeEach(() => {
    getSigningKey.mockResolvedValue({ getPublicKey: () => publicKey })
    vi.stubGlobal('fetch', vi.fn())
    fetchMock = fetch
    fetchMock.mockResolvedValue(
      Response.json({
        id_token: makeToken(),
        access_token: 'fictional-access-token',
        refresh_token: 'fictional-refresh-token',
        token_type: 'Bearer',
        expires_in: 300
      })
    )
  })

  afterEach(async () => {
    if (server) {
      await server.stop()
      server = undefined
    }
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  test('redirects unauthenticated protected pages to login', async () => {
    await createServer('local')

    const response = await server.inject('/protected')

    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('/login?returnUrl=%2Fprotected')
    expect(createJwks).not.toHaveBeenCalled()
    expect(getSigningKey).not.toHaveBeenCalled()
  })

  test('supports a local session only in an explicitly enabled local environment', async () => {
    await createServer('local', { isTest: false, isDevelopment: true })
    const login = await server.inject({ method: 'POST', url: '/local' })
    const response = await server.inject({
      url: '/protected',
      headers: { cookie: cookieFrom(login) }
    })

    expect(response.statusCode).toBe(200)
    expect(response.result.credentials.subject).toBe('fictional-subject')
    expect(response.result.credentials.displayName).toBe(
      'Fictional Development User'
    )
    expect(
      authCache.get({
        segment: 'auth-session',
        id: response.result.credentials.sessionId
      }).item
    ).toEqual({
      provider: 'local',
      subject: 'fictional-subject',
      displayName: 'Fictional Development User'
    })
    expect(Object.keys(response.result.cookie)).toEqual(['sessionId'])
    expect(response.result.cookie.sessionId).toBe(
      response.result.credentials.sessionId
    )
    expect(getSigningKey).not.toHaveBeenCalled()
  })

  test.each([
    ['deployment marker', { serviceVersion: 'fictional-service-version' }],
    ['empty deployment marker', { serviceVersion: '' }],
    ['unknown environment', { isTest: false }],
    ['production environment', { isProduction: true }]
  ])('rejects local authentication in a %s', async (_label, overrides) => {
    await expect(createServer('local', overrides)).rejects.toThrow(
      'Local authentication is only available in development or tests'
    )
  })

  test('rejects a cookie whose server-side session is missing', async () => {
    await createServer('local')
    const missing = await server.inject('/missing')
    const response = await server.inject({
      url: '/protected',
      headers: { cookie: cookieFrom(missing) }
    })

    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('/login?returnUrl=%2Fprotected')
  })

  test('removes the cached session on logout', async () => {
    await createServer('local')
    const login = await server.inject({ method: 'POST', url: '/local' })
    const cookie = cookieFrom(login)
    const logout = await server.inject({
      method: 'POST',
      url: '/logout',
      headers: { cookie }
    })
    const response = await server.inject({
      url: '/protected',
      headers: { cookie }
    })

    expect(logout.statusCode).toBe(204)
    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('/login?returnUrl=%2Fprotected')
  })

  test('rejects an expired server-side local session', async () => {
    await createServer('local', {}, 1000)
    const login = await server.inject({ method: 'POST', url: '/local' })
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000)

    const response = await server.inject({
      url: '/protected',
      headers: { cookie: cookieFrom(login) }
    })

    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('/login?returnUrl=%2Fprotected')
  })

  test('binds the OIDC attempt to a short-lived HttpOnly browser cookie', async () => {
    await createServer('entra')
    const flow = await startEntra()
    const setCookie = getCookies(flow.response).find((value) =>
      value.startsWith(`${flow.cookie.split('=')[0]}=`)
    )

    expect(flow.response.statusCode).toBe(302)
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=None')
    expect(setCookie).toContain('Secure')
    expect(setCookie).toContain('Path=/login/callback')
    expect(setCookie).toContain('Max-Age=600')
    expect(flow.attempt).not.toHaveProperty('browserBinding')
    expect(flow.attempt.browserBindingHash).toMatch(/^[a-f0-9]{64}$/)
  })

  test('uses the __Host cookie prefix and Secure flag for deployed HTTPS', async () => {
    await createServer('entra', {
      'session.cookie.secure': true
    })
    const flow = await startEntra()
    const cookieHeader = getCookies(flow.response).find((value) =>
      value.startsWith('__Host-oidc-')
    )

    expect(flow.cookie).toMatch(/^__Host-oidc-/)
    expect(cookieHeader).toContain('Secure')
    expect(cookieHeader).toContain('SameSite=None')
    expect(cookieHeader).toContain('HttpOnly')
    expect(cookieHeader).toContain('Path=/')
  })

  test('consumes the OIDC attempt, verifies its nonce, and stores only session claims', async () => {
    await createServer('entra')
    const flow = await startEntra()

    const login = await completeEntra(flow.state, flow.cookie)
    const cookie = cookieFrom(login)
    const response = await server.inject({
      url: '/protected',
      headers: { cookie }
    })

    expect(login.statusCode).toBe(204)
    expect(getSigningKey).toHaveBeenCalledWith('fictional-key')
    expect(Object.fromEntries(fetchMock.mock.calls[0][1].body)).toMatchObject({
      code: 'fictional-code',
      code_verifier: flow.attempt.codeVerifier
    })
    expect(response.statusCode).toBe(200)
    expect(response.result.credentials.subject).toBe('fictional-subject')
    expect(response.result.credentials.displayName).toBe('Fictional User')
    expect(Object.keys(response.result.cookie)).toEqual(['sessionId'])

    const stored = authCache.get({
      segment: 'auth-session',
      id: response.result.cookie.sessionId
    }).item
    expect(stored).toMatchObject({
      provider: 'entra',
      subject: 'fictional-subject',
      displayName: 'Fictional User',
      expiresAt: expect.any(Number)
    })
    expect(stored).not.toHaveProperty('idToken')
    expect(stored).not.toHaveProperty('accessToken')
    expect(stored).not.toHaveProperty('refreshToken')
    expect(cookie).not.toContain('fictional-access-token')
    expect(cookie).not.toContain('fictional-refresh-token')
    const clearedCookie = getCookies(login).find((value) =>
      value.startsWith(`${flow.cookie.split('=')[0]}=`)
    )
    expect(clearedCookie).toContain('Max-Age=0')
    expect(clearedCookie).toContain('SameSite=None')
    expect(clearedCookie).toContain('Secure')
    expect(clearedCookie).toContain('HttpOnly')
    expect(clearedCookie).toContain('Path=/login/callback')
  })

  test('rejects copied callbacks without the initiating browser cookie', async () => {
    await createServer('entra')
    const flow = await startEntra()
    const copiedCallback = await completeEntra(flow.state)

    expect(copiedCallback.statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()

    const legitimateCallback = await completeEntra(flow.state, flow.cookie)
    expect(legitimateCallback.statusCode).toBe(204)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('rejects an expired attempt even if the browser still sends its cookie', async () => {
    await createServer('entra')
    const flow = await startEntra()
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 600_001)

    const response = await completeEntra(flow.state, flow.cookie)

    expect(response.statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('rejects a tampered browser cookie without consuming the attempt', async () => {
    await createServer('entra')
    const flow = await startEntra()
    const [name, value] = flow.cookie.split('=')
    const tamperedCookie = `${name}=${value[0] === 'A' ? 'B' : 'A'}${value.slice(1)}`

    const rejected = await completeEntra(flow.state, tamperedCookie)
    expect(rejected.statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()

    const accepted = await completeEntra(flow.state, flow.cookie)
    expect(accepted.statusCode).toBe(204)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test.each(['malformed', 'duplicate'])(
    'rejects a %s browser-binding cookie',
    async (variant) => {
      await createServer('entra')
      const flow = await startEntra()
      const [name] = flow.cookie.split('=')
      const cookie =
        variant === 'duplicate'
          ? `${flow.cookie}; ${flow.cookie}`
          : `${name}=not-a-valid-binding`

      const response = await completeEntra(flow.state, cookie)

      expect(response.statusCode).toBe(401)
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  test('supports multiple simultaneous attempts and clears only the callback cookie', async () => {
    await createServer('entra')
    const first = await startEntra()
    const second = await startEntra()
    const combinedCookies = `${first.cookie}; ${second.cookie}`
    fetchMock.mockImplementation((_url, options) => {
      const code = new URLSearchParams(options.body).get('code')
      const attempt = code === 'first-code' ? first.attempt : second.attempt
      return Promise.resolve(
        Response.json({
          id_token: makeToken({ nonce: attempt.nonce }),
          access_token: 'fictional-access-token',
          token_type: 'Bearer',
          expires_in: 300
        })
      )
    })

    const firstCallback = await completeEntra(first.state, combinedCookies, {
      code: 'first-code'
    })
    const secondCallback = await completeEntra(second.state, combinedCookies, {
      code: 'second-code'
    })

    expect(first.cookie.split('=')[0]).not.toBe(second.cookie.split('=')[0])
    expect(firstCallback.statusCode).toBe(204)
    expect(secondCallback.statusCode).toBe(204)
    expect(
      getCookies(firstCallback).find((value) =>
        value.startsWith(`${first.cookie.split('=')[0]}=`)
      )
    ).toContain('Max-Age=0')
    expect(
      getCookies(firstCallback).some((value) =>
        value.startsWith(`${second.cookie.split('=')[0]}=`)
      )
    ).toBe(false)
  })

  test('only one concurrent callback can consume the OIDC attempt', async () => {
    await createServer('entra')
    const flow = await startEntra()

    const responses = await Promise.all([
      completeEntra(flow.state, flow.cookie),
      completeEntra(flow.state, flow.cookie)
    ])

    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      204, 401
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('fails closed when login-attempt storage is unavailable', async () => {
    await createServer('entra')
    const flow = await startEntra()
    vi.spyOn(server.app.oidcAttemptStore, 'consumeAttempt').mockRejectedValue(
      new Error('Redis unavailable')
    )

    const response = await completeEntra(flow.state, flow.cookie)

    expect(response.statusCode).toBe(502)
    expect(
      getCookies(response).find((value) =>
        value.startsWith(`${flow.cookie.split('=')[0]}=`)
      )
    ).toContain('Max-Age=0')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each([
    ['signature', (attempt) => makeToken({}, otherKeys.privateKey)],
    [
      'issuer',
      (attempt) =>
        makeToken({
          iss: 'https://incorrect.example.test',
          nonce: attempt.nonce
        })
    ],
    [
      'audience',
      (attempt) =>
        makeToken({ aud: 'fictional-other-client', nonce: attempt.nonce })
    ],
    [
      'authorized party',
      (attempt) =>
        makeToken({
          aud: [entra.clientId, 'fictional-other-client'],
          nonce: attempt.nonce
        })
    ],
    ['nonce', () => makeToken({ nonce: 'fictional-other-nonce' })],
    ['subject', (attempt) => makeToken({ sub: '', nonce: attempt.nonce })],
    [
      'expiry',
      (attempt) =>
        makeToken({
          exp: Math.floor(Date.now() / 1000) - 1,
          nonce: attempt.nonce
        })
    ],
    [
      'missing expiry',
      (attempt) => makeToken({ exp: undefined, nonce: attempt.nonce })
    ],
    ['malformed token', () => 'not-a-token']
  ])('rejects invalid verified claims: %s', async (_reason, token) => {
    await createServer('entra')
    const flow = await startEntra()
    fetchMock.mockResolvedValue(
      Response.json({
        id_token: token(flow.attempt),
        access_token: 'fictional-access-token',
        token_type: 'Bearer',
        expires_in: 300
      })
    )

    const response = await completeEntra(flow.state, flow.cookie)

    expect(response.statusCode).toBe(401)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('rejects an ID token whose signing key is not published', async () => {
    const error = new Error('Signing key not found')
    error.name = 'SigningKeyNotFoundError'
    getSigningKey.mockRejectedValue(error)
    await createServer('entra')
    const flow = await startEntra()
    fetchMock.mockResolvedValue(
      Response.json({
        id_token: makeToken({ nonce: flow.attempt.nonce }),
        access_token: 'fictional-access-token',
        token_type: 'Bearer',
        expires_in: 300
      })
    )

    const response = await completeEntra(flow.state, flow.cookie)

    expect(response.statusCode).toBe(401)
  })

  test('does not create a session when the signing-key service is unavailable', async () => {
    getSigningKey.mockRejectedValue(
      new Error('Signing key service unavailable')
    )
    await createServer('entra')
    const flow = await startEntra()
    fetchMock.mockResolvedValue(
      Response.json({
        id_token: makeToken({ nonce: flow.attempt.nonce }),
        access_token: 'fictional-access-token',
        token_type: 'Bearer',
        expires_in: 300
      })
    )

    const response = await completeEntra(flow.state, flow.cookie)

    expect(response.statusCode).toBe(502)
  })

  test('rejects an Entra session after the verified ID token expires', async () => {
    await createServer('entra')
    const flow = await startEntra()
    const expiry = Math.floor(Date.now() / 1000) + 5
    fetchMock.mockResolvedValue(
      Response.json({
        id_token: makeToken({ exp: expiry, nonce: flow.attempt.nonce }),
        access_token: 'fictional-access-token',
        token_type: 'Bearer',
        expires_in: 300
      })
    )
    const login = await completeEntra(flow.state, flow.cookie)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 6000)

    const response = await server.inject({
      url: '/protected',
      headers: { cookie: cookieFrom(login) }
    })

    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('/login?returnUrl=%2Fprotected')
  })

  test('does not allow local session creation with Entra configured', async () => {
    await createServer('entra')

    const response = await server.inject({ method: 'POST', url: '/local' })

    expect(response.statusCode).toBe(403)
    expect(response.headers['set-cookie']).toBeUndefined()
  })
})
