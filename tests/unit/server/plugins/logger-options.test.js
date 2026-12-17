import { vi } from 'vitest'

const { getConfig } = vi.hoisted(() => ({ getConfig: vi.fn() }))

vi.mock('#/config/config.js', () => ({
  config: { get: getConfig }
}))

describe('logger options', () => {
  beforeEach(() => {
    vi.resetModules()
    getConfig.mockImplementation((key) => {
      const settings = {
        log: {
          enabled: true,
          level: 'info',
          format: 'pino-pretty',
          redact: ['req.headers.x-custom']
        },
        serviceName: 'Fictional Service',
        serviceVersion: 'fictional-version'
      }
      return settings[key]
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  test.each(['development', 'test', 'production'])(
    'keeps mandatory redaction when NODE_ENV is %s and the configured paths are customized',
    async (nodeEnv) => {
      vi.stubEnv('NODE_ENV', nodeEnv)

      const { loggerOptions } =
        await import('#/server/plugins/logger-options.js')

      expect(loggerOptions.redact).toEqual({
        paths: expect.arrayContaining([
          'req.query',
          'req.headers',
          'res.headers',
          'queryParams',
          'payload',
          'req.headers.x-custom'
        ]),
        remove: true
      })
    }
  )
})
