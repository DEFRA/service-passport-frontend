import { vi } from 'vitest'

import { config } from '#/config/config.js'
import { createServer } from '#/server/server.js'

const { createViteServer } = vi.hoisted(() => ({
  createViteServer: vi.fn()
}))

vi.mock('vite', () => ({ createServer: createViteServer }))

function expectRoutePolicy(server, expectedPublicRoutes) {
  const routes = server.table()
  const publicRoutes = routes
    .filter((route) => route.settings.auth === false)
    .map((route) => `${route.method.toUpperCase()} ${route.path}`)
    .sort()

  expect(publicRoutes).toEqual(expectedPublicRoutes.sort())

  for (const route of routes) {
    if (route.settings.auth === false) {
      continue
    }

    expect(server.auth.lookup(route)?.strategies).toEqual(['session'])
  }
}

describe('server authentication integration', () => {
  let server
  let originalSettings
  let viteMiddleware

  beforeEach(() => {
    originalSettings = {
      isTest: config.get('isTest'),
      isDevelopment: config.get('isDevelopment'),
      isProduction: config.get('isProduction'),
      provider: config.get('auth.provider'),
      serviceVersion: config.get('serviceVersion'),
      cacheEngine: config.get('session.cache.engine')
    }

    config.set('isTest', false)
    config.set('isDevelopment', true)
    config.set('isProduction', false)
    config.set('auth.provider', 'entra')
    config.set('serviceVersion', null)
    config.set('session.cache.engine', 'memory')
    viteMiddleware = vi.fn((_request, response) => {
      response.end('fictional development asset')
    })
    createViteServer.mockResolvedValue({ middlewares: viteMiddleware })
  })

  afterEach(async () => {
    if (server) {
      await server.stop({ timeout: 0 })
      server = undefined
    }

    config.set('isTest', originalSettings.isTest)
    config.set('isDevelopment', originalSettings.isDevelopment)
    config.set('isProduction', originalSettings.isProduction)
    config.set('auth.provider', originalSettings.provider)
    config.set('serviceVersion', originalSettings.serviceVersion)
    config.set('session.cache.engine', originalSettings.cacheEngine)
    vi.clearAllMocks()
  })

  test('leaves Vite assets public while protecting application pages', async () => {
    server = await createServer()
    await server.initialize()

    const asset = await server.inject('/public/fictional-asset.js')
    const headAsset = await server.inject({
      method: 'HEAD',
      url: '/public/fictional-asset.js'
    })
    const postAsset = await server.inject({
      method: 'POST',
      url: '/public/fictional-asset.js'
    })
    const page = await server.inject('/dashboard')

    expect(asset.statusCode).toBe(200)
    expect(asset.payload).toBe('fictional development asset')
    expect(viteMiddleware.mock.calls[0][0].url).toBe('/fictional-asset.js')
    expect(headAsset.statusCode).toBe(200)
    expect(postAsset.statusCode).toBe(404)
    expect(viteMiddleware).toHaveBeenCalledTimes(2)
    expect(page.statusCode).toBe(302)
    expect(page.headers.location).toBe('/login?returnUrl=%2Fdashboard')
    expect(createViteServer).toHaveBeenCalledOnce()
  })

  test('keeps only approved routes public and applies session auth by default', async () => {
    server = await createServer()
    server.route({
      method: 'GET',
      path: '/test/default-auth',
      handler: () => 'protected by the default strategy'
    })
    await server.initialize()

    const expectedPublicRoutes = [
      'GET /cookies',
      'GET /health',
      'GET /login',
      'GET /signed-out',
      'POST /login/callback',
      'GET /public/{param*}',
      'POST /cookies'
    ]
    expectRoutePolicy(server, expectedPublicRoutes)

    const inheritedRoute = server
      .table()
      .find((route) => route.path === '/test/default-auth')
    expect(inheritedRoute.settings.auth).toBeUndefined()
    expect(server.auth.lookup(inheritedRoute)?.strategies).toEqual(['session'])

    const response = await server.inject('/test/default-auth')
    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe(
      '/login?returnUrl=%2Ftest%2Fdefault-auth'
    )
  })

  test('keeps only approved routes public in production', async () => {
    config.set('isTest', true)
    config.set('isDevelopment', false)
    config.set('isProduction', false)
    server = await createServer()
    await server.initialize()

    expectRoutePolicy(server, [
      'GET /cookies',
      'GET /favicon.ico',
      'GET /health',
      'GET /login',
      'GET /signed-out',
      'POST /login/callback',
      `GET ${config.get('assetPath')}/{param*}`,
      'POST /cookies'
    ])

    const favicon = await server.inject({
      method: 'HEAD',
      url: '/favicon.ico'
    })
    expect(favicon.statusCode).toBe(204)
  })
})
