import { config } from '#/config/config.js'
import { createServer } from '#/server/server.js'
import { statusCodes } from '#/server/common/constants/status-codes.js'

const legacyYarSessionKey = 'signedIn'

describe('legacy authentication retirement', () => {
  let server
  const configuredProvider = config.get('auth.provider')

  beforeAll(async () => {
    config.set('auth.provider', 'entra')
    server = await createServer()
    server.route({
      method: 'GET',
      path: '/test/legacy-password-state',
      options: { auth: false },
      handler(request, h) {
        request.yar.set(legacyYarSessionKey, true)
        return h.response().code(statusCodes.noContent)
      }
    })
    await server.initialize()
  })

  afterAll(async () => {
    config.set('auth.provider', configuredProvider)
    await server.stop({ timeout: 0 })
  })

  test('does not expose the retired password sign-in routes', async () => {
    const getSignIn = await server.inject('/sign-in')
    const postSignIn = await server.inject({
      method: 'POST',
      url: '/sign-in'
    })

    expect(getSignIn.statusCode).toBe(statusCodes.notFound)
    expect(postSignIn.statusCode).toBe(statusCodes.notFound)
  })

  test('the legacy Yar signed-in marker cannot authenticate an Entra route', async () => {
    const yarResponse = await server.inject('/test/legacy-password-state')
    const sessionCookie = yarResponse.headers['set-cookie']
      .find((cookie) =>
        cookie.startsWith(`${config.get('session.cache.name')}=`)
      )
      .split(';')[0]
    const response = await server.inject({
      url: '/dashboard',
      headers: { cookie: sessionCookie }
    })

    expect(yarResponse.statusCode).toBe(statusCodes.noContent)
    expect(response.statusCode).toBe(statusCodes.redirect)
    expect(response.headers.location).toBe('/login?returnUrl=%2Fdashboard')
  })
})
