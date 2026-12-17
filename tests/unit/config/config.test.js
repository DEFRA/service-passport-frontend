import { vi } from 'vitest'

const entraSettings = {
  ENTRA_TENANT_ID: 'fictional-tenant',
  ENTRA_CLIENT_ID: 'fictional-client',
  ENTRA_CLIENT_SECRET: 'fictional-secret',
  ENTRA_REDIRECT_HOST: 'https://service.example.test',
  ENTRA_AUTHORITY_HOST: 'https://authority.example.test'
}

const configEnvironmentVariables = [
  'SERVICE_VERSION',
  'HOST',
  'PORT',
  'STATIC_CACHE_TIMEOUT',
  'ASSET_PATH',
  'LOG_ENABLED',
  'LOG_LEVEL',
  'LOG_FORMAT',
  'LOG_REDACT',
  'HTTP_PROXY',
  'ENABLE_SECURE_CONTEXT',
  'SESSION_CACHE_ENGINE',
  'SESSION_CACHE_NAME',
  'SESSION_CACHE_TTL',
  'SESSION_COOKIE_TTL',
  'SESSION_COOKIE_PASSWORD',
  'SESSION_COOKIE_SECURE',
  'REDIS_HOST',
  'REDIS_USERNAME',
  'REDIS_PASSWORD',
  'REDIS_KEY_PREFIX',
  'USE_SINGLE_INSTANCE_CACHE',
  'REDIS_TLS',
  'TRACING_HEADER',
  'GOOGLE_TAG_MANAGER_KEY',
  'AUTH_PROVIDER',
  'ENTRA_CLIENT_AUTH',
  'ENTRA_FEDERATED_AUDIENCE',
  'ENTRA_FEDERATED_DURATION_SECONDS',
  'ENTRA_FEDERATED_EARLY_REFRESH_MS',
  ...Object.keys(entraSettings)
]

async function loadConfig() {
  const { config } = await import('#/config/config.js')
  return config
}

function setEntraSettings() {
  for (const [name, value] of Object.entries(entraSettings)) {
    vi.stubEnv(name, value)
  }
}

describe('authentication configuration', () => {
  beforeEach(() => {
    vi.resetModules()

    for (const name of configEnvironmentVariables) {
      vi.stubEnv(name, undefined)
    }

    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv(
      'SESSION_COOKIE_PASSWORD',
      'fictional-session-password-at-least-32-characters'
    )
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('defaults to local without Entra credentials outside production', async () => {
    vi.stubEnv('SESSION_COOKIE_PASSWORD', undefined)

    const config = await loadConfig()

    expect(config.get('auth.provider')).toBe('local')
    expect(config.get('session.cookie.password')).toBeTruthy()
    expect(config.get('auth.entra.tenantId')).toBe('')
    expect(config.get('auth.entra.clientId')).toBe('')
    expect(config.get('auth.entra.clientSecret')).toBe('')
    expect(config.get('auth.entra.redirectHost')).toBe('')
    expect(config.get('auth.entra.authorityHost')).toBe(
      'https://login.microsoftonline.com'
    )
  })

  test('defaults to Entra in production while preserving existing settings', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    setEntraSettings()

    const config = await loadConfig()

    expect(config.get('auth.provider')).toBe('entra')
    expect(config.get('serviceName')).toBe('Service Passport')
    expect(config.get('session.cache.engine')).toBe('redis')
  })

  test('requires an explicitly provided session cookie password in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('SESSION_COOKIE_PASSWORD', undefined)
    setEntraSettings()

    await expect(loadConfig()).rejects.toThrow(
      'SESSION_COOKIE_PASSWORD must be set in production'
    )
  })

  test('rejects a short session cookie password in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('SESSION_COOKIE_PASSWORD', 'fictional-short-password')
    setEntraSettings()

    await expect(loadConfig()).rejects.toThrow(
      'SESSION_COOKIE_PASSWORD must be at least 32 characters'
    )
  })

  test('rejects the development session cookie default without disclosing it', async () => {
    vi.stubEnv('SESSION_COOKIE_PASSWORD', undefined)
    const developmentConfig = await loadConfig()
    const placeholderPassword = developmentConfig.get('session.cookie.password')

    vi.resetModules()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('SESSION_COOKIE_PASSWORD', placeholderPassword)
    setEntraSettings()

    const error = await loadConfig().catch((caught) => caught)

    expect(error.message).toBe(
      'SESSION_COOKIE_PASSWORD must not use the development default in production'
    )
    expect(error.message).not.toContain(placeholderPassword)
  })

  test('rejects insecure session cookies in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('SESSION_COOKIE_SECURE', 'false')
    setEntraSettings()

    await expect(loadConfig()).rejects.toThrow(
      'SESSION_COOKIE_SECURE must be enabled in production'
    )
  })

  test.each(['ENTRA_AUTHORITY_HOST', 'ENTRA_REDIRECT_HOST'])(
    'rejects a malformed %s in production',
    async (name) => {
      vi.stubEnv('NODE_ENV', 'production')
      setEntraSettings()
      vi.stubEnv(name, 'not-an-absolute-url')

      await expect(loadConfig()).rejects.toThrow(
        `${name} must be an absolute HTTP(S) URL`
      )
    }
  )

  test.each(['ENTRA_AUTHORITY_HOST', 'ENTRA_REDIRECT_HOST'])(
    'rejects an HTTP %s in production',
    async (name) => {
      vi.stubEnv('NODE_ENV', 'production')
      setEntraSettings()
      vi.stubEnv(name, 'http://localhost:3000')

      await expect(loadConfig()).rejects.toThrow(
        `${name} must use HTTPS in production`
      )
    }
  )

  test.each(['ENTRA_AUTHORITY_HOST', 'ENTRA_REDIRECT_HOST'])(
    'rejects credentials in %s',
    async (name) => {
      vi.stubEnv('AUTH_PROVIDER', 'entra')
      setEntraSettings()
      vi.stubEnv(name, 'https://fictional-user:fictional-pass@example.test')

      await expect(loadConfig()).rejects.toThrow(
        `${name} must be an absolute HTTP(S) URL without credentials`
      )
    }
  )

  test('accepts valid HTTPS Entra URLs in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('SESSION_COOKIE_PASSWORD', 'fictional-session-password-12345')
    setEntraSettings()

    const config = await loadConfig()

    expect(config.get('auth.entra.authorityHost')).toBe(
      entraSettings.ENTRA_AUTHORITY_HOST
    )
    expect(config.get('auth.entra.redirectHost')).toBe(
      entraSettings.ENTRA_REDIRECT_HOST
    )
  })

  test('rejects local authentication in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('AUTH_PROVIDER', 'local')
    setEntraSettings()

    await expect(loadConfig()).rejects.toThrow(/auth\.provider/)
  })

  test('rejects an unknown authentication provider', async () => {
    vi.stubEnv('AUTH_PROVIDER', 'unknown')
    setEntraSettings()

    await expect(loadConfig()).rejects.toThrow(/auth\.provider/)
  })

  test('reads Entra settings from the environment', async () => {
    vi.stubEnv('AUTH_PROVIDER', 'entra')
    setEntraSettings()

    const config = await loadConfig()

    expect(config.get('auth.entra')).toEqual({
      tenantId: entraSettings.ENTRA_TENANT_ID,
      clientId: entraSettings.ENTRA_CLIENT_ID,
      clientAuth: 'secret',
      clientSecret: entraSettings.ENTRA_CLIENT_SECRET,
      federated: {
        audience: 'service_passport_frontend',
        durationSeconds: 300,
        earlyRefreshMs: 60000
      },
      redirectHost: entraSettings.ENTRA_REDIRECT_HOST,
      authorityHost: entraSettings.ENTRA_AUTHORITY_HOST
    })
  })

  test('uses the default authority host when none is supplied', async () => {
    vi.stubEnv('AUTH_PROVIDER', 'entra')
    setEntraSettings()
    vi.stubEnv('ENTRA_AUTHORITY_HOST', undefined)

    const config = await loadConfig()

    expect(config.get('auth.entra.authorityHost')).toBe(
      'https://login.microsoftonline.com'
    )
  })

  test('rejects missing Entra credentials in development', async () => {
    vi.stubEnv('AUTH_PROVIDER', 'entra')

    await expect(loadConfig()).rejects.toThrow(
      'ENTRA_TENANT_ID must be set when Entra authentication is enabled'
    )
  })

  test.each([
    'ENTRA_TENANT_ID',
    'ENTRA_CLIENT_ID',
    'ENTRA_CLIENT_SECRET',
    'ENTRA_REDIRECT_HOST'
  ])('requires %s in production', async (name) => {
    vi.stubEnv('NODE_ENV', 'production')
    setEntraSettings()
    vi.stubEnv(name, undefined)

    await expect(loadConfig()).rejects.toThrow(
      `${name} must be set when Entra authentication is enabled`
    )
  })

  test.each(Object.keys(entraSettings))(
    'rejects a whitespace-only %s in Entra mode',
    async (name) => {
      vi.stubEnv('AUTH_PROVIDER', 'entra')
      setEntraSettings()
      vi.stubEnv(name, '   ')

      await expect(loadConfig()).rejects.toThrow(
        `${name} must be set when Entra authentication is enabled`
      )
    }
  )

  test('redacts the client secret in serialized configuration', async () => {
    vi.stubEnv('AUTH_PROVIDER', 'entra')
    setEntraSettings()

    const config = await loadConfig()
    const serialized = config.toString()

    expect(serialized).not.toContain(entraSettings.ENTRA_CLIENT_SECRET)
    expect(JSON.parse(serialized).auth.entra.clientSecret).toBe('[Sensitive]')
  })

  test('accepts federated mode without a client secret in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    setEntraSettings()
    vi.stubEnv('ENTRA_CLIENT_AUTH', 'federated')
    vi.stubEnv('ENTRA_CLIENT_SECRET', undefined)
    vi.stubEnv('ENTRA_FEDERATED_AUDIENCE', 'fictional-audience')
    vi.stubEnv('ENTRA_FEDERATED_DURATION_SECONDS', '600')
    vi.stubEnv('ENTRA_FEDERATED_EARLY_REFRESH_MS', '30000')

    const config = await loadConfig()

    expect(config.get('auth.entra.clientAuth')).toBe('federated')
    expect(config.get('auth.entra.federated')).toEqual({
      audience: 'fictional-audience',
      durationSeconds: 600,
      earlyRefreshMs: 30000
    })
  })

  test('rejects unknown client authentication methods', async () => {
    vi.stubEnv('ENTRA_CLIENT_AUTH', 'unknown')

    await expect(loadConfig()).rejects.toThrow(/auth\.entra\.clientAuth/)
  })

  test.each([
    ['ENTRA_FEDERATED_AUDIENCE', '   '],
    ['ENTRA_FEDERATED_DURATION_SECONDS', '59'],
    ['ENTRA_FEDERATED_DURATION_SECONDS', '3601'],
    ['ENTRA_FEDERATED_DURATION_SECONDS', '1.5'],
    ['ENTRA_FEDERATED_EARLY_REFRESH_MS', '-1'],
    ['ENTRA_FEDERATED_EARLY_REFRESH_MS', '300000']
  ])('rejects invalid %s in federated mode', async (name, value) => {
    vi.stubEnv('AUTH_PROVIDER', 'entra')
    setEntraSettings()
    vi.stubEnv('ENTRA_CLIENT_AUTH', 'federated')
    vi.stubEnv(name, value)

    await expect(loadConfig()).rejects.toThrow()
  })

  test('preserves production cookie checks in federated mode', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    setEntraSettings()
    vi.stubEnv('ENTRA_CLIENT_AUTH', 'federated')
    vi.stubEnv('ENTRA_CLIENT_SECRET', undefined)
    vi.stubEnv('SESSION_COOKIE_SECURE', 'false')

    await expect(loadConfig()).rejects.toThrow(
      'SESSION_COOKIE_SECURE must be enabled in production'
    )
  })
})
