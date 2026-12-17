import convict from 'convict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import convictFormatWithValidator from 'convict-format-with-validator'

const dirname = path.dirname(fileURLToPath(import.meta.url))

const fourHoursMs = 14400000
const oneWeekMs = 604800000
const developmentSessionCookiePassword =
  'the-password-must-be-at-least-32-characters-long'

const isProduction = process.env.NODE_ENV === 'production'
const isTest = process.env.NODE_ENV === 'test'
const isDevelopment = process.env.NODE_ENV === 'development'

convict.addFormats(convictFormatWithValidator)

export const config = convict({
  serviceVersion: {
    doc: 'The service version, this variable is injected into your docker container in CDP environments',
    format: String,
    nullable: true,
    default: null,
    env: 'SERVICE_VERSION'
  },
  host: {
    doc: 'The IP address to bind',
    format: 'ipaddress',
    default: '0.0.0.0',
    env: 'HOST'
  },
  port: {
    doc: 'The port to bind.',
    format: 'port',
    default: 3000,
    env: 'PORT'
  },
  staticCacheTimeout: {
    doc: 'Static cache timeout in milliseconds',
    format: Number,
    default: oneWeekMs,
    env: 'STATIC_CACHE_TIMEOUT'
  },
  serviceName: {
    doc: 'Applications Service Name',
    format: String,
    default: 'Service Passport'
  },
  root: {
    doc: 'Project root',
    format: String,
    default: path.resolve(dirname, '../..')
  },
  assetPath: {
    doc: 'Asset path',
    format: String,
    default: '/public',
    env: 'ASSET_PATH'
  },
  isProduction: {
    doc: 'If this application running in the production environment',
    format: Boolean,
    default: isProduction
  },
  isDevelopment: {
    doc: 'If this application running in the development environment',
    format: Boolean,
    default: isDevelopment
  },
  isTest: {
    doc: 'If this application running in the test environment',
    format: Boolean,
    default: isTest
  },
  log: {
    enabled: {
      doc: 'Is logging enabled',
      format: Boolean,
      default: process.env.NODE_ENV !== 'test',
      env: 'LOG_ENABLED'
    },
    level: {
      doc: 'Logging level',
      format: ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'],
      default: 'info',
      env: 'LOG_LEVEL'
    },
    format: {
      doc: 'Format to output logs in.',
      format: ['ecs', 'pino-pretty'],
      default: isProduction ? 'ecs' : 'pino-pretty',
      env: 'LOG_FORMAT'
    },
    redact: {
      doc: 'Log paths to redact',
      format: Array,
      default: isProduction
        ? ['req.headers.authorization', 'req.headers.cookie', 'res.headers']
        : [],
      env: 'LOG_REDACT'
    }
  },
  httpProxy: {
    doc: 'HTTP Proxy',
    format: String,
    nullable: true,
    default: null,
    env: 'HTTP_PROXY'
  },
  isSecureContextEnabled: {
    doc: 'Enable Secure Context',
    format: Boolean,
    default: isProduction,
    env: 'ENABLE_SECURE_CONTEXT'
  },
  session: {
    cache: {
      engine: {
        doc: 'backend cache is written to',
        format: ['redis', 'memory'],
        default: isProduction ? 'redis' : 'memory',
        env: 'SESSION_CACHE_ENGINE'
      },
      name: {
        doc: 'server side session cache name',
        format: String,
        default: 'session',
        env: 'SESSION_CACHE_NAME'
      },
      ttl: {
        doc: 'server side session cache ttl',
        format: Number,
        default: fourHoursMs,
        env: 'SESSION_CACHE_TTL'
      }
    },
    cookie: {
      ttl: {
        doc: 'Session cookie ttl',
        format: Number,
        default: fourHoursMs,
        env: 'SESSION_COOKIE_TTL'
      },
      password: {
        doc: 'session cookie password',
        format: String,
        default: developmentSessionCookiePassword,
        env: 'SESSION_COOKIE_PASSWORD',
        sensitive: true
      },
      secure: {
        doc: 'set secure flag on cookie',
        format: Boolean,
        default: isProduction,
        env: 'SESSION_COOKIE_SECURE'
      }
    }
  },
  redis: {
    host: {
      doc: 'Redis cache host',
      format: String,
      default: '127.0.0.1',
      env: 'REDIS_HOST'
    },
    username: {
      doc: 'Redis cache username',
      format: String,
      default: '',
      env: 'REDIS_USERNAME'
    },
    password: {
      doc: 'Redis cache password',
      format: '*',
      default: '',
      sensitive: true,
      env: 'REDIS_PASSWORD'
    },
    keyPrefix: {
      doc: 'Redis cache key prefix name used to isolate the cached results across multiple clients',
      format: String,
      default: 'service-passport-frontend:',
      env: 'REDIS_KEY_PREFIX'
    },
    useSingleInstanceCache: {
      doc: 'Connect to a single instance of redis instead of a cluster.',
      format: Boolean,
      default: !isProduction,
      env: 'USE_SINGLE_INSTANCE_CACHE'
    },
    useTLS: {
      doc: 'Connect to redis using TLS',
      format: Boolean,
      default: isProduction,
      env: 'REDIS_TLS'
    }
  },
  nunjucks: {
    watch: {
      doc: 'Reload templates when they are changed.',
      format: Boolean,
      default: isDevelopment
    },
    noCache: {
      doc: 'Use a cache and recompile templates each time',
      format: Boolean,
      default: isDevelopment
    }
  },
  tracing: {
    header: {
      doc: 'Which header to track',
      format: String,
      default: 'x-cdp-request-id',
      env: 'TRACING_HEADER'
    }
  },
  cookieConsent: {
    name: {
      doc: 'Name of cookie that stores the user consent preference',
      format: String,
      default: `${encodeURIComponent('service-passport-frontend')}_policy`
    },
    policy: {
      clearInvalid: {
        doc: 'Clear the cookie if it fails validation (e.g. bad JSON)',
        format: Boolean,
        default: true
      },
      encoding: {
        doc: 'Hapi cookie encoding — base64json automatically serialises objects',
        format: String,
        default: 'base64json'
      },
      isSameSite: {
        doc: 'SameSite attribute — Lax allows the cookie on top-level navigations',
        format: String,
        default: 'Lax'
      },
      isSecure: {
        doc: 'Secure flag — only send cookie over HTTPS in production',
        format: Boolean,
        default: isProduction
      }
    },
    config: {
      ttl: {
        doc: 'Cookie time-to-live in milliseconds (1 year)',
        format: 'nat',
        default: 1000 * 60 * 60 * 24 * 365
      }
    }
  },
  auth: {
    provider: {
      doc: 'Authentication provider',
      format: isProduction ? ['entra'] : ['entra', 'local'],
      default: isProduction ? 'entra' : 'local',
      env: 'AUTH_PROVIDER'
    },
    entra: {
      tenantId: {
        doc: 'Entra tenant ID',
        format: String,
        default: '',
        env: 'ENTRA_TENANT_ID'
      },
      clientId: {
        doc: 'Entra client ID',
        format: String,
        default: '',
        env: 'ENTRA_CLIENT_ID'
      },
      clientAuth: {
        doc: 'Entra client authentication method',
        format: ['secret', 'federated'],
        default: 'secret',
        env: 'ENTRA_CLIENT_AUTH'
      },
      clientSecret: {
        doc: 'Entra client secret',
        format: String,
        default: '',
        env: 'ENTRA_CLIENT_SECRET',
        sensitive: true
      },
      federated: {
        audience: {
          doc: 'Audience for the AWS STS web identity token',
          format: String,
          default: 'service_passport_frontend',
          env: 'ENTRA_FEDERATED_AUDIENCE'
        },
        durationSeconds: {
          doc: 'AWS STS web identity token lifetime in seconds (60-3600)',
          format: 'int',
          default: 300,
          env: 'ENTRA_FEDERATED_DURATION_SECONDS'
        },
        earlyRefreshMs: {
          doc: 'Refresh the AWS STS token this many milliseconds before expiry',
          format: 'int',
          default: 60000,
          env: 'ENTRA_FEDERATED_EARLY_REFRESH_MS'
        }
      },
      redirectHost: {
        doc: 'Entra redirect host',
        format: String,
        default: '',
        env: 'ENTRA_REDIRECT_HOST'
      },
      authorityHost: {
        doc: 'Entra authority host',
        format: String,
        default: 'https://login.microsoftonline.com',
        env: 'ENTRA_AUTHORITY_HOST'
      }
    }
  },
  googleAnalytics: {
    googleTagManagerKey: {
      doc: 'Google Tag Manager container ID (e.g. GTM-XXXXXXXX)',
      format: String,
      default: '',
      env: 'GOOGLE_TAG_MANAGER_KEY'
    }
  }
})

config.validate({ allowed: 'strict' })

if (isProduction) {
  const sessionCookiePassword = config.get('session.cookie.password')

  if (!process.env.SESSION_COOKIE_PASSWORD) {
    throw new Error('SESSION_COOKIE_PASSWORD must be set in production')
  }
  if (sessionCookiePassword.length < 32) {
    throw new Error('SESSION_COOKIE_PASSWORD must be at least 32 characters')
  }
  if (sessionCookiePassword === developmentSessionCookiePassword) {
    throw new Error(
      'SESSION_COOKIE_PASSWORD must not use the development default in production'
    )
  }
  if (!config.get('session.cookie.secure')) {
    throw new Error('SESSION_COOKIE_SECURE must be enabled in production')
  }
}

if (config.get('auth.provider') === 'entra') {
  const requiredSettings = [
    ['auth.entra.tenantId', 'ENTRA_TENANT_ID'],
    ['auth.entra.clientId', 'ENTRA_CLIENT_ID'],
    ...(config.get('auth.entra.clientAuth') === 'secret'
      ? [['auth.entra.clientSecret', 'ENTRA_CLIENT_SECRET']]
      : []),
    ['auth.entra.redirectHost', 'ENTRA_REDIRECT_HOST'],
    ['auth.entra.authorityHost', 'ENTRA_AUTHORITY_HOST']
  ]

  for (const [key, env] of requiredSettings) {
    if (!config.get(key).trim()) {
      throw new Error(`${env} must be set when Entra authentication is enabled`)
    }
  }

  if (config.get('auth.entra.clientAuth') === 'federated') {
    const { audience, durationSeconds, earlyRefreshMs } = config.get(
      'auth.entra.federated'
    )
    if (!audience.trim() || audience.length > 1000) {
      throw new Error('ENTRA_FEDERATED_AUDIENCE must contain 1-1000 characters')
    }
    if (durationSeconds < 60 || durationSeconds > 3600) {
      throw new Error(
        'ENTRA_FEDERATED_DURATION_SECONDS must be between 60 and 3600'
      )
    }
    if (earlyRefreshMs < 0 || earlyRefreshMs >= durationSeconds * 1000) {
      throw new Error(
        'ENTRA_FEDERATED_EARLY_REFRESH_MS must be non-negative and shorter than the token lifetime'
      )
    }
  }

  const urlSettings = [
    ['auth.entra.authorityHost', 'ENTRA_AUTHORITY_HOST'],
    ['auth.entra.redirectHost', 'ENTRA_REDIRECT_HOST']
  ]

  for (const [key, env] of urlSettings) {
    let url
    try {
      url = new URL(config.get(key))
    } catch {
      throw new Error(`${env} must be an absolute HTTP(S) URL`)
    }

    if (
      !['http:', 'https:'].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      throw new Error(
        `${env} must be an absolute HTTP(S) URL without credentials`
      )
    }
    if (isProduction && url.protocol !== 'https:') {
      throw new Error(`${env} must use HTTPS in production`)
    }
  }
}
