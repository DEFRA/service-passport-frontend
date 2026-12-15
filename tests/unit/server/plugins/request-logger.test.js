import { Writable } from 'node:stream'

import Hapi from '@hapi/hapi'

import { afterEach, expect, test } from 'vitest'

import { requestLogger } from '#/server/plugins/request-logger.js'
import { requestTracing } from '#/server/plugins/request-tracing.js'

const markerValues = [
  'fictional-code-marker',
  'fictional-state-marker',
  'fictional-id-token-marker',
  'fictional-cookie-marker',
  'fictional-authorization-marker',
  'fictional-payload-marker',
  'fictional-response-cookie-marker',
  'fictional-callback-error-marker',
  'fictional-returnUrl-sensitive-query-marker'
]

describe('request logger sensitive-data handling', () => {
  let server
  let logOutput

  beforeEach(async () => {
    const chunks = []
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString())
        callback()
      }
    })
    logOutput = () => chunks.join('')
    server = Hapi.server()

    await server.register([
      {
        plugin: requestLogger.plugin,
        options: {
          ...requestLogger.options,
          enabled: true,
          transport: undefined,
          stream,
          logPayload: true,
          logQueryParams: true
        }
      },
      requestTracing
    ])

    server.route([
      {
        method: 'POST',
        path: '/ordinary',
        handler: (_request, h) =>
          h
            .response({ success: true })
            .header(
              'set-cookie',
              `session=${markerValues[6]}; HttpOnly; SameSite=Lax`
            )
      },
      {
        method: 'GET',
        path: '/login',
        handler: (_request, h) => h.response().code(204)
      },
      {
        method: 'POST',
        path: '/login/callback',
        handler: () => {
          throw new Error(markerValues[7])
        }
      }
    ])

    await server.initialize()
  })

  afterEach(async () => {
    if (server) {
      await server.stop()
      server = undefined
    }
  })

  test('redacts queries, request and response headers, and logged payloads', async () => {
    const response = await server.inject({
      method: 'POST',
      url: `/ordinary?code=${markerValues[0]}&state=${markerValues[1]}&id_token=${markerValues[2]}`,
      headers: {
        authorization: `Bearer ${markerValues[4]}`,
        cookie: `session=${markerValues[3]}`,
        'x-cdp-request-id': 'fictional-trace-correlation'
      },
      payload: { credential: markerValues[5] }
    })

    const logs = logOutput()

    expect(response.statusCode).toBe(200)
    for (const marker of markerValues) {
      expect(logs).not.toContain(marker)
    }
    expect(logs).toContain('/ordinary')
    expect(logs).toContain('"statusCode":200')
  })

  test('does not log callback request details or raw callback errors', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/login/callback',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Bearer ${markerValues[4]}`,
        cookie: `oidc=${markerValues[3]}`
      },
      payload: new URLSearchParams({
        code: markerValues[0],
        state: markerValues[1]
      }).toString()
    })

    const logs = logOutput()

    expect(response.statusCode).toBe(500)
    for (const marker of markerValues) {
      expect(logs).not.toContain(marker)
    }
  })

  test('does not log returnUrl values or nested query parameters', async () => {
    const returnUrl = `/dashboard?selection=${markerValues[8]}`
    const response = await server.inject(
      `/login?returnUrl=${encodeURIComponent(returnUrl)}`
    )
    const logs = logOutput()

    expect(response.statusCode).toBe(204)
    expect(logs).not.toContain(returnUrl)
    expect(logs).not.toContain(markerValues[8])
  })
})
