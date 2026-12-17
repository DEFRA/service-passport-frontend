import * as cheerio from 'cheerio'
import { generateKeyPairSync } from 'node:crypto'

import Jwt from '@hapi/jwt'
import { vi } from 'vitest'

import { config } from '#/config/config.js'
import { createServer } from '#/server/server.js'
import { auth } from '#/server/plugins/auth.js'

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

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' })

function makeToken(nonce, displayName = 'Fictional User') {
  return Jwt.token.generate(
    {
      iss: `${entra.authorityHost}/${entra.tenantId}/v2.0`,
      aud: entra.clientId,
      sub: 'fictional-subject',
      name: displayName,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce
    },
    { key: keys.privateKey, algorithm: 'RS256' },
    { header: { kid: 'fictional-key' } }
  )
}

function getSetCookies(response) {
  const cookies = response.headers['set-cookie'] ?? []
  return Array.isArray(cookies) ? cookies : [cookies]
}

function getCookie(response, name) {
  return getSetCookies(response)
    .find((cookie) => cookie.startsWith(`${name}=`))
    ?.split(';')[0]
}

function cookieHeader(...cookies) {
  return cookies.filter(Boolean).join('; ')
}

describe('login routes', () => {
  let server
  let fetchMock
  let originalSettings

  async function createRouteServer(provider, overrides = {}) {
    config.set('auth.provider', provider)
    config.set('auth.entra.tenantId', entra.tenantId)
    config.set('auth.entra.clientId', entra.clientId)
    config.set('auth.entra.clientAuth', 'secret')
    config.set('auth.entra.clientSecret', entra.clientSecret)
    config.set('auth.entra.redirectHost', entra.redirectHost)
    config.set('auth.entra.authorityHost', entra.authorityHost)
    config.set('session.cache.engine', 'memory')
    config.set('session.cache.name', 'session')
    config.set('session.cache.ttl', 60_000)
    config.set('isTest', true)
    config.set('isDevelopment', false)
    config.set('isProduction', false)
    config.set('serviceVersion', null)

    for (const [key, value] of Object.entries(overrides)) {
      config.set(key, value)
    }

    server = await createServer()
    server.route([
      {
        method: 'GET',
        path: '/test/protected',
        options: { auth: 'session' },
        handler: (request) => request.auth.credentials
      },
      {
        method: 'GET',
        path: '/test/yar-set',
        options: { auth: false },
        handler: (request, h) => {
          request.yar.set('fictional-progress', 'journey-progress-retained')
          return h.response().code(204)
        }
      },
      {
        method: 'GET',
        path: '/test/yar-read',
        options: { auth: false },
        handler: (request) => request.yar.get('fictional-progress')
      },
      {
        method: 'POST',
        path: '/test/protected-post',
        options: { auth: 'session' },
        handler: () => 'Protected form was submitted'
      }
    ])
    await server.initialize()
    return server
  }

  async function startEntraLogin(
    displayName,
    loginUrl = '/login',
    headers = {}
  ) {
    const response = await server.inject({ url: loginUrl, headers })
    const authorizationUrl = new URL(response.headers.location)
    const state = authorizationUrl.searchParams.get('state')
    const attempt = { nonce: authorizationUrl.searchParams.get('nonce') }
    const cookieName = getSetCookies(response)
      .map((cookie) => cookie.split('=')[0])
      .find((name) => name === 'entra-oidc')
    const stateCookie = getCookie(response, cookieName)

    fetchMock.mockResolvedValue(
      Response.json({
        id_token: makeToken(attempt.nonce, displayName),
        access_token: 'fictional-access-token',
        token_type: 'Bearer',
        expires_in: 300
      })
    )

    return { attempt, stateCookie, cookieName, response, state }
  }

  async function injectCallback(state, cookie, extraPayload = {}) {
    const payload = new URLSearchParams({ state, ...extraPayload })
    return server.inject({
      method: 'POST',
      url: '/login/callback',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(cookie ? { cookie } : {})
      },
      payload: payload.toString()
    })
  }

  beforeEach(() => {
    originalSettings = {
      provider: config.get('auth.provider'),
      entra: config.get('auth.entra'),
      cacheEngine: config.get('session.cache.engine'),
      cacheName: config.get('session.cache.name'),
      cacheTtl: config.get('session.cache.ttl'),
      isTest: config.get('isTest'),
      isDevelopment: config.get('isDevelopment'),
      isProduction: config.get('isProduction'),
      serviceVersion: config.get('serviceVersion')
    }
    getSigningKey.mockResolvedValue({ getPublicKey: () => publicKey })
    vi.stubGlobal('fetch', vi.fn())
    fetchMock = fetch
  })

  afterEach(async () => {
    if (server) {
      await server.stop({ timeout: 0 })
      server = undefined
    }

    config.set('auth.provider', originalSettings.provider)
    config.set('auth.entra', originalSettings.entra)
    config.set('session.cache.engine', originalSettings.cacheEngine)
    config.set('session.cache.name', originalSettings.cacheName)
    config.set('session.cache.ttl', originalSettings.cacheTtl)
    config.set('isTest', originalSettings.isTest)
    config.set('isDevelopment', originalSettings.isDevelopment)
    config.set('isProduction', originalSettings.isProduction)
    config.set('serviceVersion', originalSettings.serviceVersion)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  test('initiates Entra sign-in and creates the authenticated session once', async () => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()

    expect(flow.response.statusCode).toBe(302)
    const authorizationParams = new URL(flow.response.headers.location)
      .searchParams
    expect(authorizationParams.get('response_type')).toBe('code')
    expect(authorizationParams.get('response_mode')).toBe('form_post')
    expect(authorizationParams.get('code_challenge_method')).toBe('S256')
    const stateCookie = getSetCookies(flow.response).find((cookie) =>
      cookie.startsWith(`${flow.cookieName}=`)
    )
    expect(stateCookie).toContain('SameSite=None')
    expect(stateCookie).toContain('Secure')
    expect(stateCookie).toContain('HttpOnly')
    expect(stateCookie).toContain('Max-Age=600')

    const response = await injectCallback(flow.state, flow.stateCookie, {
      code: 'fictional-code'
    })
    const authCookie = getCookie(response, 'auth-session')
    const protectedResponse = await server.inject({
      url: '/test/protected',
      headers: { cookie: authCookie }
    })
    const authenticatedPage = await server.inject({
      url: '/',
      headers: { cookie: authCookie }
    })
    const $ = cheerio.load(authenticatedPage.payload)

    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('/')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(protectedResponse.statusCode).toBe(200)
    expect(protectedResponse.result).toMatchObject({
      subject: 'fictional-subject',
      displayName: 'Fictional User'
    })
    expect($('.defra-header__account-name').text()).toBe(
      'Signed in as Fictional User'
    )
    expect($('form[action="/logout"][method="post"]')).toHaveLength(1)
    expect(
      getSetCookies(response).find((cookie) =>
        cookie.startsWith(`${flow.cookieName}=`)
      )
    ).toContain('Max-Age=0')
    const logoutWithoutCrumb = await server.inject({
      method: 'POST',
      url: '/logout',
      headers: { cookie: authCookie },
      payload: {}
    })
    expect(logoutWithoutCrumb.statusCode).toBe(403)
  })

  test('preserves dashboard selection through Entra sign-in', async () => {
    await createRouteServer('entra')
    const dashboardUrl = '/dashboard?view=delivery&journey=plants'
    const unauthenticated = await server.inject(dashboardUrl)

    expect(unauthenticated.statusCode).toBe(302)
    expect(unauthenticated.headers.location).toBe(
      `/login?returnUrl=${encodeURIComponent(dashboardUrl)}`
    )

    const flow = await startEntraLogin(
      undefined,
      unauthenticated.headers.location
    )
    const response = await injectCallback(flow.state, flow.stateCookie, {
      code: 'fictional-code'
    })

    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe(dashboardUrl)
  })

  test.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    '/dashboard?view=%ZZ',
    '/login',
    '/login/callback',
    '/logout',
    '/dashboard/../login'
  ])(
    'falls back to the home page for unsafe return URL %s',
    async (returnUrl) => {
      await createRouteServer('entra')
      const flow = await startEntraLogin(
        undefined,
        `/login?returnUrl=${encodeURIComponent(returnUrl)}`
      )
      const response = await injectCallback(flow.state, flow.stateCookie, {
        code: 'fictional-code'
      })

      expect(response.statusCode).toBe(302)
      expect(response.headers.location).toBe('/')
    }
  )

  test('escapes the verified display name in the header', async () => {
    await createRouteServer('entra')
    const displayName = '<img src=x onerror=fictional()> & "'
    const flow = await startEntraLogin(displayName)
    const response = await injectCallback(flow.state, flow.stateCookie, {
      code: 'fictional-code'
    })
    const authCookie = getCookie(response, 'auth-session')
    const page = await server.inject({
      url: '/',
      headers: { cookie: authCookie }
    })
    const $ = cheerio.load(page.payload)

    expect(response.statusCode).toBe(302)
    expect($('.defra-header__account-name').text()).toBe(
      `Signed in as ${displayName}`
    )
    expect($('.defra-header__account-name img')).toHaveLength(0)
    expect(page.payload).not.toContain(displayName)
  })

  test('rejects copied callbacks and relies on Entra to reject replayed authorization codes', async () => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()
    let codeUsed = false
    fetchMock.mockImplementation(() => {
      if (codeUsed) {
        return Promise.resolve(
          Response.json({ error: 'invalid_grant' }, { status: 400 })
        )
      }
      codeUsed = true
      return Promise.resolve(
        Response.json({
          id_token: makeToken(flow.attempt.nonce),
          access_token: 'fictional-access-token',
          token_type: 'Bearer',
          expires_in: 300
        })
      )
    })

    const copied = await injectCallback(flow.state, undefined, {
      code: 'fictional-code'
    })
    const successful = await injectCallback(flow.state, flow.stateCookie, {
      code: 'fictional-code'
    })
    const replay = await injectCallback(flow.state, flow.stateCookie, {
      code: 'fictional-code'
    })

    expect(copied.statusCode).toBe(401)
    expect(successful.statusCode).toBe(302)
    expect(replay.statusCode).toBe(401)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  test('rejects a tampered sealed OIDC state cookie', async () => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()
    const [name, value] = flow.stateCookie.split('=')
    const tamperedCookie = `${name}=${value[0] === 'A' ? 'B' : 'A'}${value.slice(1)}`

    const response = await injectCallback(flow.state, tamperedCookie, {
      code: 'fictional-code'
    })

    expect(response.statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(
      getSetCookies(response).find((cookie) =>
        cookie.startsWith(`${flow.cookieName}=`)
      )
    ).toContain('Max-Age=0')
  })

  test('rejects malformed callback payloads without exposing submitted values', async () => {
    await createRouteServer('entra')

    const response = await injectCallback('not-valid-state', undefined, {
      code: 'fictional-invalid-code',
      unexpected: 'fictional-unexpected-value'
    })

    expect(response.statusCode).toBe(400)
    expect(response.payload).not.toContain('fictional-invalid-code')
    expect(response.payload).not.toContain('fictional-unexpected-value')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each([
    ['missing code', {}],
    ['empty code', { code: '' }],
    ['oversized code', { code: 'x'.repeat(4097) }],
    [
      'success and error together',
      { code: 'fictional-code', error: 'access_denied' }
    ],
    ['empty state', { code: 'fictional-code', state: '' }]
  ])('rejects a callback payload with %s', async (_label, payload) => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()

    const response = await injectCallback(flow.state, flow.stateCookie, payload)

    expect(response.statusCode).toBe(400)
    expect(getCookie(response, 'auth-session')).toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each(['code', 'state'])(
    'rejects duplicate %s form fields',
    async (field) => {
      await createRouteServer('entra')
      const flow = await startEntraLogin()
      const payload = new URLSearchParams({
        code: 'fictional-code',
        state: flow.state
      })
      payload.append(field, payload.get(field))

      const response = await server.inject({
        method: 'POST',
        url: '/login/callback',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          cookie: flow.stateCookie
        },
        payload: payload.toString()
      })

      expect(response.statusCode).toBe(400)
      expect(getCookie(response, 'auth-session')).toBeUndefined()
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  test('does not use callback query parameters as a substitute for the form payload', async () => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()
    const query = new URLSearchParams({
      state: flow.state,
      code: 'fictional-code'
    })

    const response = await server.inject({
      method: 'POST',
      url: `/login/callback?${query}`,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: flow.stateCookie
      },
      payload: ''
    })

    expect(response.statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('rejects non-form callback payloads', async () => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()

    const response = await server.inject({
      method: 'POST',
      url: '/login/callback',
      headers: { cookie: flow.stateCookie },
      payload: { state: flow.state, code: 'fictional-code' }
    })

    expect(response.statusCode).toBe(415)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('clears the OIDC state cookie after a malformed callback', async () => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()

    const response = await injectCallback(flow.state, flow.stateCookie, {
      code: 'fictional-code',
      unexpected: 'fictional-extra-payload'
    })

    expect(response.statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(response.payload).not.toContain('fictional-extra-payload')
    expect(
      getSetCookies(response).find((cookie) =>
        cookie.startsWith(`${flow.cookieName}=`)
      )
    ).toContain('Max-Age=0')
  })

  test('handles an Entra error response generically and clears the state cookie', async () => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()

    const response = await injectCallback(flow.state, flow.stateCookie, {
      error: 'access_denied',
      error_description: 'fictional-provider-error-details'
    })

    expect(response.statusCode).toBe(401)
    expect(response.payload).not.toContain('access_denied')
    expect(response.payload).not.toContain('fictional-provider-error-details')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(
      getSetCookies(response).find((cookie) =>
        cookie.startsWith(`${flow.cookieName}=`)
      )
    ).toContain('Max-Age=0')
  })

  test('rejects GET callbacks without consuming the login attempt', async () => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()
    const query = new URLSearchParams({
      state: flow.state,
      code: 'fictional-code'
    })

    const response = await server.inject({
      method: 'GET',
      url: `/login/callback?${query}`,
      headers: { cookie: flow.stateCookie }
    })

    expect(response.statusCode).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('redirects unauthenticated page requests and rejects protected POSTs', async () => {
    await createRouteServer('entra')

    const journey = await server.inject('/')
    const dashboard = await server.inject('/dashboard')
    const head = await server.inject({ method: 'HEAD', url: '/dashboard' })
    const post = await server.inject({
      method: 'POST',
      url: '/test/protected-post'
    })

    expect(journey.statusCode).toBe(302)
    expect(journey.headers.location).toBe('/login')
    expect(dashboard.statusCode).toBe(302)
    expect(dashboard.headers.location).toBe('/login?returnUrl=%2Fdashboard')
    expect(head.statusCode).toBe(302)
    expect(head.headers.location).toBe('/login?returnUrl=%2Fdashboard')
    expect(post.statusCode).toBe(401)
    expect(post.payload).not.toContain('Protected form was submitted')
  })

  test('keeps health, cookie policy and production static routes public', async () => {
    await createRouteServer('entra')

    const health = await server.inject('/health')
    const cookies = await server.inject('/cookies')
    const favicon = await server.inject('/favicon.ico')
    const asset = await server.inject('/public/fictional-missing-asset.js')

    expect(health.statusCode).toBe(200)
    expect(cookies.statusCode).toBe(200)
    expect(favicon.statusCode).toBe(204)
    expect(asset.statusCode).toBe(404)
  })

  test('supports a fixed local fake user and requires CSRF protection', async () => {
    await createRouteServer('local')
    const journey = await server.inject('/test/yar-set')
    const journeyCookie = getCookie(journey, 'session')
    const loginPage = await server.inject({
      url: '/login',
      headers: { cookie: journeyCookie }
    })
    const $ = cheerio.load(loginPage.payload)
    const crumb = $('form[action="/login/local"] input[name="crumb"]').val()
    const crumbCookie = getCookie(loginPage, 'crumb')

    expect(loginPage.statusCode).toBe(200)
    expect(loginPage.payload).toContain('Local development sign in')
    expect($('.defra-header__account')).toHaveLength(0)

    const loginResponse = await server.inject({
      method: 'POST',
      url: '/login/local',
      headers: { cookie: cookieHeader(journeyCookie, crumbCookie) },
      payload: { crumb, displayName: 'Fictional Browser-Supplied Name' }
    })
    const authCookie = getCookie(loginResponse, 'auth-session')

    expect(loginResponse.statusCode).toBe(302)
    expect(loginResponse.headers.location).toBe('/')

    const protectedResponse = await server.inject({
      url: '/test/protected',
      headers: { cookie: authCookie }
    })
    expect(protectedResponse.statusCode).toBe(200)
    expect(protectedResponse.result.subject).toBe('local-development-user')
    expect(protectedResponse.result.displayName).toBe(
      'Fictional Development User'
    )

    const authenticatedPage = await server.inject({
      url: '/',
      headers: { cookie: cookieHeader(journeyCookie, authCookie) }
    })
    const $authenticatedPage = cheerio.load(authenticatedPage.payload)
    expect(authenticatedPage.statusCode).toBe(200)
    expect($authenticatedPage('.defra-header__account-name').text()).toBe(
      'Signed in as Fictional Development User'
    )

    const noCrumb = await server.inject({
      method: 'POST',
      url: '/logout',
      headers: {
        cookie: cookieHeader(journeyCookie, authCookie)
      },
      payload: {}
    })
    expect(noCrumb.statusCode).toBe(403)
  })

  test('preserves only a safe local login destination', async () => {
    await createRouteServer('local')
    const dashboardUrl = '/dashboard?view=delivery&journey=plants'
    const loginPage = await server.inject(
      `/login?returnUrl=${encodeURIComponent(dashboardUrl)}`
    )
    const $ = cheerio.load(loginPage.payload)
    const returnUrl = $(
      'form[action="/login/local"] input[name="returnUrl"]'
    ).val()
    const crumb = $('form[action="/login/local"] input[name="crumb"]').val()
    const crumbCookie = getCookie(loginPage, 'crumb')

    expect(returnUrl).toBe(dashboardUrl)

    const successfulLogin = await server.inject({
      method: 'POST',
      url: '/login/local',
      headers: { cookie: crumbCookie },
      payload: { crumb, returnUrl }
    })
    expect(successfulLogin.statusCode).toBe(302)
    expect(successfulLogin.headers.location).toBe(dashboardUrl)

    const unsafeLogin = await server.inject({
      method: 'POST',
      url: '/login/local',
      headers: { cookie: crumbCookie },
      payload: { crumb, returnUrl: '//evil.example' }
    })
    expect(unsafeLogin.statusCode).toBe(302)
    expect(unsafeLogin.headers.location).toBe('/')
  })

  test('logout requires POST and CSRF, clears auth and journey data', async () => {
    await createRouteServer('local')
    const journey = await server.inject('/test/yar-set')
    const journeyCookie = getCookie(journey, 'session')
    const loginPage = await server.inject({
      url: '/login',
      headers: { cookie: journeyCookie }
    })
    const $loginPage = cheerio.load(loginPage.payload)
    const loginCrumb = $loginPage(
      'form[action="/login/local"] input[name="crumb"]'
    ).val()
    const loginCrumbCookie = getCookie(loginPage, 'crumb')
    const loginResponse = await server.inject({
      method: 'POST',
      url: '/login/local',
      headers: { cookie: cookieHeader(journeyCookie, loginCrumbCookie) },
      payload: { crumb: loginCrumb }
    })
    const authCookie = getCookie(loginResponse, 'auth-session')

    const authenticatedPage = await server.inject({
      url: '/',
      headers: { cookie: cookieHeader(journeyCookie, authCookie) }
    })
    const $authenticatedPage = cheerio.load(authenticatedPage.payload)
    const crumb = $authenticatedPage(
      'form[action="/logout"] input[name="crumb"]'
    ).val()
    const crumbCookie = getCookie(authenticatedPage, 'crumb')

    const getLogout = await server.inject('/logout')
    expect(getLogout.statusCode).toBe(404)

    const logout = await server.inject({
      method: 'POST',
      url: '/logout',
      headers: {
        cookie: cookieHeader(journeyCookie, crumbCookie, authCookie)
      },
      payload: { crumb }
    })
    expect(logout.statusCode).toBe(302)
    expect(logout.headers.location).toBe('/login')
    expect(
      getSetCookies(logout).find((cookie) => cookie.startsWith('auth-session='))
    ).toContain('Max-Age=0')
    const clearedJourneyCookie = getCookie(logout, 'session')
    expect(clearedJourneyCookie).not.toBe(journeyCookie)

    const protectedResponse = await server.inject({
      url: '/test/protected',
      headers: { cookie: clearedJourneyCookie }
    })
    const journeyAfterLogout = await server.inject({
      url: '/test/yar-read',
      headers: { cookie: clearedJourneyCookie }
    })

    expect(protectedResponse.statusCode).toBe(302)
    expect(protectedResponse.headers.location).toBe(
      '/login?returnUrl=%2Ftest%2Fprotected'
    )
    expect(journeyAfterLogout.result).toBeNull()
  })

  test('signs out and clears journey data after the Entra session expires', async () => {
    await createRouteServer('entra', { 'session.cache.ttl': 300_000 })
    const journey = await server.inject('/test/yar-set')
    const journeyCookie = getCookie(journey, 'session')
    const flow = await startEntraLogin()
    const callback = await injectCallback(flow.state, flow.stateCookie, {
      code: 'fictional-code'
    })
    const authCookie = getCookie(callback, 'auth-session')
    const authenticatedPage = await server.inject({
      url: '/',
      headers: { cookie: cookieHeader(journeyCookie, authCookie) }
    })
    const crumb = cheerio
      .load(authenticatedPage.payload)(
        'form[action="/logout"] input[name="crumb"]'
      )
      .val()
    const crumbCookie = getCookie(authenticatedPage, 'crumb')

    expect(journeyCookie).toBeTruthy()
    expect(authCookie).toBeTruthy()
    expect(crumb).toBeTruthy()
    expect(crumbCookie).toBeTruthy()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)

    const logout = await server.inject({
      method: 'POST',
      url: '/logout',
      headers: {
        cookie: cookieHeader(journeyCookie, authCookie, crumbCookie)
      },
      payload: { crumb }
    })
    const signedOutCookie = getCookie(logout, 'auth-signed-out')
    const clearedJourneyCookie = getCookie(logout, 'session')

    expect(logout.statusCode).toBe(302)
    expect(logout.headers.location).toBe('/signed-out')
    expect(signedOutCookie).toBeTruthy()
    expect(
      getSetCookies(logout).find((cookie) => cookie.startsWith('auth-session='))
    ).toContain('Max-Age=0')
    expect(clearedJourneyCookie).toBeTruthy()
    expect(clearedJourneyCookie).not.toBe(journeyCookie)

    const journeyAfterLogout = await server.inject({
      url: '/test/yar-read',
      headers: { cookie: clearedJourneyCookie }
    })
    expect(journeyAfterLogout.result).toBeNull()

    const loginPage = await server.inject({
      url: '/login',
      headers: { cookie: signedOutCookie }
    })
    expect(loginPage.statusCode).toBe(200)
    expect(
      cheerio.load(loginPage.payload)('a[href="/login?signIn=1"]')
    ).toHaveLength(1)

    const noCrumb = await server.inject({
      method: 'POST',
      url: '/logout',
      headers: { cookie: cookieHeader(clearedJourneyCookie, signedOutCookie) },
      payload: {}
    })
    expect(noCrumb.statusCode).toBe(403)
  })

  test('Entra logout requires an explicit choice before signing in again', async () => {
    await createRouteServer('entra')
    const flow = await startEntraLogin()
    const callback = await injectCallback(flow.state, flow.stateCookie, {
      code: 'fictional-code'
    })
    const authCookie = getCookie(callback, 'auth-session')
    const authenticatedPage = await server.inject({
      url: '/',
      headers: { cookie: authCookie }
    })
    const crumb = cheerio
      .load(authenticatedPage.payload)(
        'form[action="/logout"] input[name="crumb"]'
      )
      .val()
    const crumbCookie = getCookie(authenticatedPage, 'crumb')
    const logout = await server.inject({
      method: 'POST',
      url: '/logout',
      headers: { cookie: cookieHeader(authCookie, crumbCookie) },
      payload: { crumb }
    })
    const signedOutCookie = getCookie(logout, 'auth-signed-out')

    expect(logout.statusCode).toBe(302)
    expect(logout.headers.location).toBe('/signed-out')
    expect(signedOutCookie).toBeTruthy()
    expect(
      getSetCookies(logout).find((cookie) => cookie.startsWith('auth-session='))
    ).toContain('Max-Age=0')
    const signedOutPage = await server.inject({
      url: logout.headers.location,
      headers: { cookie: signedOutCookie }
    })
    expect(signedOutPage.statusCode).toBe(200)
    expect(signedOutPage.payload).toContain('You have signed out')
    expect(
      cheerio.load(signedOutPage.payload)('a[href="/login?signIn=1"]')
    ).toHaveLength(1)

    const protectedPage = await server.inject({
      url: '/test/protected',
      headers: { cookie: cookieHeader(authCookie, signedOutCookie) }
    })
    expect(protectedPage.statusCode).toBe(302)
    expect(protectedPage.headers.location).toBe(
      '/login?returnUrl=%2Ftest%2Fprotected'
    )

    const loginPage = await server.inject({
      url: protectedPage.headers.location,
      headers: { cookie: signedOutCookie }
    })
    expect(loginPage.statusCode).toBe(200)
    const signInLink = cheerio
      .load(loginPage.payload)('a[href^="/login?"]')
      .attr('href')
    expect(signInLink).toBe('/login?signIn=1&returnUrl=%2Ftest%2Fprotected')

    const signIn = await server.inject({
      url: signInLink,
      headers: { cookie: signedOutCookie }
    })
    expect(signIn.statusCode).toBe(302)
    expect(new URL(signIn.headers.location).origin).toBe(entra.authorityHost)
    expect(
      getSetCookies(signIn).find((cookie) =>
        cookie.startsWith('auth-signed-out=')
      )
    ).toContain('Max-Age=0')
  })

  test('refuses local authentication outside explicit test or development mode', async () => {
    config.set('auth.provider', 'local')
    config.set('isTest', false)
    config.set('isDevelopment', false)
    config.set('isProduction', false)
    config.set('serviceVersion', 'fictional-deployment')
    server = (await import('@hapi/hapi')).default.server()

    await expect(server.register(auth)).rejects.toThrow(
      'Local authentication is only available in development or tests'
    )
  })
})
