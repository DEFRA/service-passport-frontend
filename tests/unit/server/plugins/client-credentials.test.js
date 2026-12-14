import Https from 'node:https'

import { beforeEach, afterEach, describe, expect, test, vi } from 'vitest'

const { getConfig, send, createClient } = vi.hoisted(() => ({
  getConfig: vi.fn(),
  send: vi.fn(),
  createClient: vi.fn()
}))

vi.mock('#/config/config.js', () => ({ config: { get: getConfig } }))
vi.mock('@aws-sdk/client-sts', () => ({
  STSClient: class {
    constructor(options) {
      createClient(options)
    }

    send(command) {
      return send(command)
    }
  },
  GetWebIdentityTokenCommand: class {
    constructor(input) {
      this.input = input
    }
  }
}))

const now = 1000000
const federated = {
  audience: 'fictional-audience',
  durationSeconds: 300,
  earlyRefreshMs: 60000
}

async function loadHelper() {
  const { getClientAuthParams } =
    await import('#/server/plugins/client-credentials.js')
  return getClientAuthParams
}

describe('client authentication parameters', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    getConfig.mockImplementation((key) => {
      const values = {
        'auth.entra.clientAuth': 'federated',
        'auth.entra.clientSecret': 'fictional-secret',
        'auth.entra.federated': federated
      }
      return values[key]
    })
    send.mockResolvedValue({
      WebIdentityToken: 'fictional-assertion',
      Expiration: new Date(now + 300000)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('uses the client secret without creating an STS client', async () => {
    getConfig.mockImplementation((key) =>
      key === 'auth.entra.clientAuth' ? 'secret' : 'fictional-secret'
    )
    const getParams = await loadHelper()

    await expect(getParams()).resolves.toEqual({
      client_secret: 'fictional-secret'
    })
    expect(createClient).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  test('rejects a missing client secret', async () => {
    getConfig.mockImplementation((key) =>
      key === 'auth.entra.clientAuth' ? 'secret' : ''
    )
    const getParams = await loadHelper()

    await expect(getParams()).rejects.toThrow(/ENTRA_CLIENT_SECRET/)
    expect(createClient).not.toHaveBeenCalled()
  })

  test('requests and caches a federated assertion through the global HTTPS agent', async () => {
    const getParams = await loadHelper()

    const first = await getParams()
    const second = await getParams()

    expect(first).toEqual({
      client_assertion_type:
        'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: 'fictional-assertion'
    })
    expect(second).toEqual(first)
    expect(createClient).toHaveBeenCalledWith({
      requestHandler: { httpsAgent: Https.globalAgent }
    })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0].input).toEqual({
      Audience: ['fictional-audience'],
      SigningAlgorithm: 'RS256',
      DurationSeconds: 300
    })
  })

  test('refreshes within the early-refresh window', async () => {
    const getParams = await loadHelper()
    await getParams()
    vi.mocked(Date.now).mockReturnValue(now + 240000)
    send.mockResolvedValueOnce({
      WebIdentityToken: 'fictional-new-assertion',
      Expiration: new Date(now + 540000)
    })

    await expect(getParams()).resolves.toMatchObject({
      client_assertion: 'fictional-new-assertion'
    })
    expect(send).toHaveBeenCalledTimes(2)
  })

  test('shares an in-flight STS request', async () => {
    let resolveRequest
    send.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve
      })
    )
    const getParams = await loadHelper()
    const first = getParams()
    const second = getParams()

    expect(send).toHaveBeenCalledTimes(1)
    resolveRequest({
      WebIdentityToken: 'fictional-assertion',
      Expiration: new Date(now + 300000)
    })
    await expect(Promise.all([first, second])).resolves.toHaveLength(2)
  })

  test('surfaces STS failures and retries on the next request', async () => {
    send.mockRejectedValueOnce(new Error('fictional STS failure'))
    const getParams = await loadHelper()

    await expect(getParams()).rejects.toThrow('fictional STS failure')
    await expect(getParams()).resolves.toHaveProperty(
      'client_assertion',
      'fictional-assertion'
    )
    expect(send).toHaveBeenCalledTimes(2)
  })

  test.each([
    [{ Expiration: new Date(now + 300000) }, 'no web identity token'],
    [
      { WebIdentityToken: 'fictional-assertion' },
      'invalid web identity token expiration'
    ],
    [
      { WebIdentityToken: 'fictional-assertion', Expiration: new Date(now) },
      'invalid web identity token expiration'
    ]
  ])(
    'rejects an incomplete or expired STS response',
    async (response, error) => {
      send.mockResolvedValueOnce(response)
      const getParams = await loadHelper()

      await expect(getParams()).rejects.toThrow(error)
    }
  )
})
