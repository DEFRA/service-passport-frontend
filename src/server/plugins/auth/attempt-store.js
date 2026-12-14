import { createHash, timingSafeEqual } from 'node:crypto'

import { config } from '#/config/config.js'
import { isSafeRedirect } from '../../common/helpers/is-safe-redirect.js'

const keyNamespace = 'auth:oidc:attempt:'
const attemptTtlSeconds = 600
const attemptTtlMs = attemptTtlSeconds * 1000
const randomValuePattern = /^[A-Za-z0-9_-]{43}$/
const hashPattern = /^[a-f0-9]{64}$/

function getKey(state) {
  return `${keyNamespace}${createHash('sha256').update(state).digest('hex')}`
}

function isValidState(state) {
  return typeof state === 'string' && randomValuePattern.test(state)
}

function isValidAttempt(attempt) {
  return (
    attempt &&
    typeof attempt === 'object' &&
    !Array.isArray(attempt) &&
    typeof attempt.nonce === 'string' &&
    randomValuePattern.test(attempt.nonce) &&
    typeof attempt.codeVerifier === 'string' &&
    /^[A-Za-z0-9._~-]{43,128}$/.test(attempt.codeVerifier) &&
    typeof attempt.browserBindingHash === 'string' &&
    hashPattern.test(attempt.browserBindingHash) &&
    (!Object.hasOwn(attempt, 'returnUrl') ||
      (typeof attempt.returnUrl === 'string' &&
        attempt.returnUrl.length <= 2000 &&
        isSafeRedirect(attempt.returnUrl))) &&
    !Object.hasOwn(attempt, 'browserBinding')
  )
}

function serializeAttempt(attempt) {
  if (!isValidAttempt(attempt)) {
    throw new TypeError('OIDC login attempt is invalid')
  }
  return JSON.stringify(attempt)
}

function parseAttempt(value) {
  try {
    const attempt = JSON.parse(value)
    if (!isValidAttempt(attempt)) {
      throw new Error('Invalid attempt')
    }
    return attempt
  } catch {
    throw new Error('Stored OIDC login attempt is invalid')
  }
}

function matchesBrowserBinding(attempt, browserBinding) {
  if (
    typeof browserBinding !== 'string' ||
    !randomValuePattern.test(browserBinding)
  ) {
    return false
  }

  const expected = Buffer.from(attempt.browserBindingHash, 'hex')
  const actual = createHash('sha256').update(browserBinding).digest()
  return timingSafeEqual(expected, actual)
}

function createMemoryAttemptStore() {
  const attempts = new Map()

  return {
    async storeAttempt(state, attempt) {
      if (!isValidState(state)) {
        throw new TypeError('Invalid OIDC state')
      }
      const key = getKey(state)
      const existing = attempts.get(key)
      if (existing && existing.expiresAt > Date.now()) {
        return false
      }
      attempts.set(key, {
        value: serializeAttempt(attempt),
        expiresAt: Date.now() + attemptTtlMs
      })
      return true
    },
    async consumeAttempt(state, browserBinding) {
      if (
        !isValidState(state) ||
        !randomValuePattern.test(browserBinding ?? '')
      ) {
        return null
      }
      const key = getKey(state)
      const stored = attempts.get(key)
      if (!stored || stored.expiresAt <= Date.now()) {
        attempts.delete(key)
        return null
      }
      const attempt = parseAttempt(stored.value)
      if (!matchesBrowserBinding(attempt, browserBinding)) {
        return null
      }
      attempts.delete(key)
      return attempt
    }
  }
}

function createRedisAttemptStore(redisClient) {
  return {
    async storeAttempt(state, attempt) {
      if (!isValidState(state)) {
        throw new TypeError('Invalid OIDC state')
      }
      const result = await redisClient.set(
        getKey(state),
        serializeAttempt(attempt),
        'EX',
        attemptTtlSeconds,
        'NX'
      )
      return result === 'OK'
    },
    async consumeAttempt(state, browserBinding) {
      if (
        !isValidState(state) ||
        !randomValuePattern.test(browserBinding ?? '')
      ) {
        return null
      }
      const key = getKey(state)
      const value = await redisClient.get(key)
      if (value === null) {
        return null
      }

      const attempt = parseAttempt(value)
      if (!matchesBrowserBinding(attempt, browserBinding)) {
        return null
      }

      const consumedValue = await redisClient.getdel(key)
      if (consumedValue === null || consumedValue !== value) {
        return null
      }

      return parseAttempt(consumedValue)
    }
  }
}

export function createAttemptStore({ redisClient } = {}) {
  const engine = config.get('session.cache.engine')
  const serviceVersion = config.get('serviceVersion')
  const isLocalEnvironment =
    (config.get('isDevelopment') || config.get('isTest')) &&
    !config.get('isProduction') &&
    serviceVersion === null

  if (engine === 'memory') {
    if (!isLocalEnvironment) {
      throw new Error(
        'In-memory OIDC attempt storage is only allowed in local development or tests'
      )
    }
    return createMemoryAttemptStore()
  }

  if (engine !== 'redis') {
    throw new Error(`Unsupported OIDC attempt storage engine: ${engine}`)
  }

  if (!redisClient) {
    throw new Error('Redis client is required for OIDC attempt storage')
  }

  return createRedisAttemptStore(redisClient)
}
