import { createHash, generateKeyPairSync } from 'node:crypto'

import Jwt from '@hapi/jwt'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const { getConfig, getClientAuthParams, getSigningKey, createJwks } =
  vi.hoisted(() => ({
    getConfig: vi.fn(),
    getClientAuthParams: vi.fn(),
    getSigningKey: vi.fn(),
    createJwks: vi.fn(() => ({ getSigningKey }))
  }))

vi.mock('#/config/config.js', () => ({ config: { get: getConfig } }))
vi.mock('#/server/plugins/client-credentials.js', () => ({
  getClientAuthParams
}))
vi.mock('jwks-rsa', () => ({ default: createJwks }))

const settings = {
  authorityHost: 'https://authority.example.test/',
  tenantId: 'fictional-tenant',
  clientId: 'fictional-client',
  redirectHost: 'https://service.example.test'
}
const issuer = 'https://authority.example.test/fictional-tenant/v2.0'
const nonce = 'fictional-nonce'
const verifier = 'a'.repeat(43)
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' })

function makeToken(overrides = {}, privateKey = keys.privateKey, options = {}) {
  return Jwt.token.generate(
    {
      iss: issuer,
      aud: settings.clientId,
      sub: 'fictional-subject',
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      ...overrides
    },
    { key: privateKey, algorithm: 'RS256' },
    { header: { kid: 'fictional-key' }, ...options }
  )
}

async function loadOidc() {
  return import('#/server/plugins/auth/oidc.js')
}

describe('Entra OIDC', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    getConfig.mockReturnValue(settings)
    getClientAuthParams.mockResolvedValue({
      client_secret: 'fictional-secret'
    })
    getSigningKey.mockResolvedValue({ getPublicKey: () => publicKey })
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test('builds authorization requests with independent random values and S256 PKCE', async () => {
    const { buildAuthorizationRequest } = await loadOidc()
    const first = buildAuthorizationRequest()
    const second = buildAuthorizationRequest()
    const url = new URL(first.url)
    const params = url.searchParams

    expect(`${url.origin}${url.pathname}`).toBe(
      'https://authority.example.test/fictional-tenant/oauth2/v2.0/authorize'
    )
    expect(Object.fromEntries(params)).toEqual({
      client_id: settings.clientId,
      response_type: 'code',
      response_mode: 'form_post',
      redirect_uri: 'https://service.example.test/login/callback',
      scope: 'openid profile email',
      state: first.state,
      nonce: first.nonce,
      code_challenge: createHash('sha256')
        .update(first.codeVerifier)
        .digest('base64url'),
      code_challenge_method: 'S256'
    })
    const randomValues = [
      first.state,
      first.nonce,
      first.codeVerifier,
      second.state,
      second.nonce,
      second.codeVerifier
    ]
    expect(new Set(randomValues).size).toBe(randomValues.length)
    for (const value of randomValues) {
      expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/)
    }
  })

  test.each([
    ['secret', { client_secret: 'fictional-secret' }],
    [
      'federated',
      {
        client_assertion_type: 'fictional-assertion-type',
        client_assertion: 'fictional-assertion'
      }
    ]
  ])(
    'exchanges the code using %s client authentication',
    async (_mode, auth) => {
      getClientAuthParams.mockResolvedValue(auth)
      const tokens = {
        id_token: 'fictional-id-token',
        access_token: 'fictional-access-token',
        token_type: 'Bearer',
        expires_in: 300
      }
      fetch.mockResolvedValue(Response.json(tokens))
      const timeout = vi.spyOn(AbortSignal, 'timeout')
      const { exchangeCode } = await loadOidc()

      await expect(
        exchangeCode({ code: 'fictional-code', codeVerifier: verifier })
      ).resolves.toEqual(tokens)

      const [url, options] = fetch.mock.calls[0]
      expect(url).toBe(
        'https://authority.example.test/fictional-tenant/oauth2/v2.0/token'
      )
      expect(options.method).toBe('POST')
      expect(options.redirect).toBe('error')
      expect(options.signal).toBeInstanceOf(AbortSignal)
      expect(timeout).toHaveBeenCalledWith(5000)
      expect(Object.fromEntries(options.body)).toEqual({
        client_id: settings.clientId,
        grant_type: 'authorization_code',
        code: 'fictional-code',
        code_verifier: verifier,
        redirect_uri: 'https://service.example.test/login/callback',
        ...auth
      })
    }
  )

  test.each([
    null,
    {},
    { code: '', codeVerifier: verifier },
    { code: 'fictional-code', codeVerifier: 'short' },
    { code: 'fictional-code', codeVerifier: '!'.repeat(43) }
  ])(
    'rejects invalid exchange parameters without contacting Entra',
    async (input) => {
      const { exchangeCode } = await loadOidc()

      await expect(exchangeCode(input)).rejects.toMatchObject({
        output: { statusCode: 401 }
      })
      expect(fetch).not.toHaveBeenCalled()
      expect(getClientAuthParams).not.toHaveBeenCalled()
    }
  )

  test.each([
    null,
    [],
    {},
    { id_token: 'fictional-id-token', token_type: 'Bearer' },
    { id_token: 'fictional-id-token', access_token: 'fictional-access-token' },
    {
      id_token: 'fictional-id-token',
      access_token: 'fictional-access-token',
      token_type: 'unexpected'
    },
    {
      id_token: 'fictional-id-token',
      access_token: 'fictional-access-token',
      token_type: 'Bearer',
      expires_in: -1
    }
  ])('rejects malformed token responses', async (body) => {
    fetch.mockResolvedValue(Response.json(body))
    const { exchangeCode } = await loadOidc()

    await expect(
      exchangeCode({ code: 'fictional-code', codeVerifier: verifier })
    ).rejects.toMatchObject({
      message: 'Authentication service unavailable',
      output: { statusCode: 502 }
    })
  })

  test.each([
    ['redirect', () => Response.redirect('https://other.example.test', 302)],
    ['invalid JSON', () => new Response('not-json')],
    ['server error', () => new Response('', { status: 503 })]
  ])('rejects %s from the token endpoint', async (_case, response) => {
    fetch.mockResolvedValue(response())
    const { exchangeCode } = await loadOidc()

    await expect(
      exchangeCode({ code: 'fictional-code', codeVerifier: verifier })
    ).rejects.toMatchObject({
      message: 'Authentication service unavailable',
      output: { statusCode: 502 }
    })
  })

  test('returns generic errors for rejected grants, network failures and client authentication failures', async () => {
    const { exchangeCode } = await loadOidc()
    const input = { code: 'fictional-code', codeVerifier: verifier }
    fetch.mockResolvedValueOnce(
      new Response('fictional-detail', { status: 400 })
    )
    await expect(exchangeCode(input)).rejects.toMatchObject({
      message: 'Authentication failed',
      output: { statusCode: 401 }
    })
    fetch.mockRejectedValueOnce(new Error('fictional-detail'))
    await expect(exchangeCode(input)).rejects.toMatchObject({
      message: 'Authentication service unavailable',
      output: { statusCode: 502 }
    })
    getClientAuthParams.mockRejectedValueOnce(new Error('fictional-detail'))
    await expect(exchangeCode(input)).rejects.toMatchObject({
      message: 'Authentication service unavailable',
      output: { statusCode: 502 }
    })
  })

  test('verifies a signed ID token against tenant keys and claims', async () => {
    const { verifyIdToken } = await loadOidc()

    await expect(verifyIdToken(makeToken(), { nonce })).resolves.toMatchObject({
      sub: 'fictional-subject',
      nonce
    })
    expect(getSigningKey).toHaveBeenCalledWith('fictional-key')
    expect(createJwks).toHaveBeenCalledWith(
      expect.objectContaining({
        jwksUri:
          'https://authority.example.test/fictional-tenant/discovery/v2.0/keys',
        cache: true,
        rateLimit: true,
        fetcher: expect.any(Function)
      })
    )
  })

  test('retrieves and caches the published signing key', async () => {
    const { default: realJwks } = await vi.importActual('jwks-rsa')
    createJwks.mockImplementationOnce((options) => realJwks(options))
    fetch.mockResolvedValueOnce(
      Response.json({
        keys: [
          {
            ...keys.publicKey.export({ format: 'jwk' }),
            kid: 'fictional-key',
            use: 'sig',
            alg: 'RS256'
          }
        ]
      })
    )
    const { verifyIdToken } = await loadOidc()

    await expect(verifyIdToken(makeToken(), { nonce })).resolves.toMatchObject({
      sub: 'fictional-subject'
    })
    await expect(verifyIdToken(makeToken(), { nonce })).resolves.toMatchObject({
      sub: 'fictional-subject'
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0]).toBe(
      'https://authority.example.test/fictional-tenant/discovery/v2.0/keys'
    )
  })

  test.each([
    ['signature', () => makeToken({}, otherKeys.privateKey)],
    ['issuer', () => makeToken({ iss: 'https://incorrect.example.test' })],
    ['audience', () => makeToken({ aud: 'fictional-other-client' })],
    ['missing expiry', () => makeToken({ exp: undefined })],
    ['expired', () => makeToken({ exp: Math.floor(Date.now() / 1000) - 1 })],
    ['missing subject', () => makeToken({ sub: undefined })],
    ['missing issued-at', () => makeToken({}, keys.privateKey, { iat: false })],
    [
      'future issued-at',
      () => makeToken({ iat: Math.floor(Date.now() / 1000) + 61 })
    ],
    ['missing nonce', () => makeToken({ nonce: undefined })],
    ['wrong nonce', () => makeToken({ nonce: 'fictional-other-nonce' })],
    [
      'missing authorized party',
      () => makeToken({ aud: [settings.clientId, 'fictional-other-client'] })
    ],
    [
      'wrong authorized party',
      () => makeToken({ azp: 'fictional-other-client' })
    ],
    ['malformed token', () => 'not-a-token'],
    [
      'missing key ID',
      () => makeToken({}, keys.privateKey, { header: { kid: undefined } })
    ],
    [
      'wrong algorithm',
      () =>
        Jwt.token.generate(
          { sub: 'fictional-subject' },
          { key: 'fictional-signing-key', algorithm: 'HS256' },
          { header: { kid: 'fictional-key' } }
        )
    ]
  ])('rejects invalid ID tokens: %s', async (_reason, token) => {
    const { verifyIdToken } = await loadOidc()

    await expect(verifyIdToken(token(), { nonce })).rejects.toMatchObject({
      message: 'Authentication failed',
      output: { statusCode: 401 }
    })
  })

  test('accepts multiple audiences when the authorized party matches', async () => {
    const { verifyIdToken } = await loadOidc()
    const token = makeToken({
      aud: [settings.clientId, 'fictional-other-client'],
      azp: settings.clientId
    })

    await expect(verifyIdToken(token, { nonce })).resolves.toMatchObject({
      azp: settings.clientId
    })
  })

  test('requires an expected nonce before looking up a signing key', async () => {
    const { verifyIdToken } = await loadOidc()

    await expect(verifyIdToken(makeToken())).rejects.toMatchObject({
      output: { statusCode: 401 }
    })
    await expect(verifyIdToken(makeToken(), null)).rejects.toMatchObject({
      output: { statusCode: 401 }
    })
    expect(getSigningKey).not.toHaveBeenCalled()
  })

  test('distinguishes an unknown key from an unavailable key service without exposing details', async () => {
    const { verifyIdToken } = await loadOidc()
    const missingKey = new Error('fictional-detail')
    missingKey.name = 'SigningKeyNotFoundError'
    getSigningKey.mockRejectedValueOnce(missingKey)
    await expect(verifyIdToken(makeToken(), { nonce })).rejects.toMatchObject({
      message: 'Authentication failed',
      output: { statusCode: 401 }
    })
    getSigningKey.mockRejectedValueOnce(new Error('fictional-detail'))
    await expect(verifyIdToken(makeToken(), { nonce })).rejects.toMatchObject({
      message: 'Authentication service unavailable',
      output: { statusCode: 502 }
    })
  })

  test('fetches JWKS with a timeout and without following redirects', async () => {
    const { verifyIdToken } = await loadOidc()
    await verifyIdToken(makeToken(), { nonce })
    const { fetcher } = createJwks.mock.calls[0][0]
    fetch.mockResolvedValueOnce(Response.json({ keys: [] }))
    const timeout = vi.spyOn(AbortSignal, 'timeout')

    await expect(
      fetcher('https://authority.example.test/keys')
    ).resolves.toEqual({
      keys: []
    })
    expect(fetch).toHaveBeenCalledWith(
      'https://authority.example.test/keys',
      expect.objectContaining({
        redirect: 'error',
        signal: expect.any(AbortSignal)
      })
    )
    expect(timeout).toHaveBeenCalledWith(5000)

    fetch.mockResolvedValueOnce(
      Response.redirect('https://other.example.test', 302)
    )
    await expect(
      fetcher('https://authority.example.test/keys')
    ).rejects.toThrow()
  })
})
