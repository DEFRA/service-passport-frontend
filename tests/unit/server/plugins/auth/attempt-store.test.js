import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { config } from '#/config/config.js'
import { createAttemptStore } from '#/server/plugins/auth/attempt-store.js'

const state = 'A'.repeat(43)
const browserBinding = 'B'.repeat(43)
const attempt = {
  nonce: 'C'.repeat(43),
  codeVerifier: 'D'.repeat(43),
  browserBindingHash: createHash('sha256').update(browserBinding).digest('hex')
}

function createRedisMock() {
  const values = new Map()
  return {
    status: 'ready',
    set: vi.fn(async (key, value, expiryMode, ttl, nxMode) => {
      if (nxMode === 'NX' && values.has(key)) {
        return null
      }
      if (expiryMode !== 'EX' || ttl !== 600) {
        throw new Error('Unexpected Redis expiry')
      }
      values.set(key, value)
      return 'OK'
    }),
    get: vi.fn(async (key) => values.get(key) ?? null),
    getdel: vi.fn(async (key) => {
      const value = values.get(key) ?? null
      values.delete(key)
      return value
    }),
    quit: vi.fn(async () => 'OK'),
    disconnect: vi.fn()
  }
}

describe('OIDC attempt store', () => {
  let redisClient

  beforeEach(() => {
    config.set('session.cache.engine', 'redis')
    config.set('isProduction', false)
    config.set('isDevelopment', false)
    config.set('isTest', true)
    config.set('serviceVersion', null)
    redisClient = createRedisMock()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  test('stores only the browser-binding hash and consumes the attempt once', async () => {
    const store = createAttemptStore({ redisClient })
    const expectedKey = `auth:oidc:attempt:${createHash('sha256').update(state).digest('hex')}`

    await expect(store.storeAttempt(state, attempt)).resolves.toBe(true)
    expect(redisClient.set).toHaveBeenCalledWith(
      expectedKey,
      JSON.stringify(attempt),
      'EX',
      600,
      'NX'
    )
    expect(redisClient.set.mock.calls[0][1]).not.toContain(browserBinding)
    await expect(store.consumeAttempt(state, browserBinding)).resolves.toEqual(
      attempt
    )
    await expect(
      store.consumeAttempt(state, browserBinding)
    ).resolves.toBeNull()
  })

  test('does not overwrite an existing attempt', async () => {
    const store = createAttemptStore({ redisClient })

    await expect(store.storeAttempt(state, attempt)).resolves.toBe(true)
    await expect(
      store.storeAttempt(state, { ...attempt, nonce: 'E'.repeat(43) })
    ).resolves.toBe(false)
    await expect(store.consumeAttempt(state, browserBinding)).resolves.toEqual(
      attempt
    )
  })

  test('keeps safe dashboard destinations attached to their own attempts', async () => {
    const store = createAttemptStore({ redisClient })
    const first = {
      ...attempt,
      returnUrl: '/dashboard?view=delivery&journey=plants'
    }
    const second = {
      ...attempt,
      nonce: 'E'.repeat(43),
      returnUrl: '/dashboard?view=horticulture&journey=orchards'
    }
    const secondState = 'F'.repeat(43)

    await store.storeAttempt(state, first)
    await store.storeAttempt(secondState, second)

    await expect(store.consumeAttempt(state, browserBinding)).resolves.toEqual(
      first
    )
    await expect(
      store.consumeAttempt(secondState, browserBinding)
    ).resolves.toEqual(second)
    await expect(
      store.consumeAttempt(state, browserBinding)
    ).resolves.toBeNull()
  })

  test('allows only one concurrent callback to consume an attempt', async () => {
    const store = createAttemptStore({ redisClient })
    await store.storeAttempt(state, attempt)

    const results = await Promise.all([
      store.consumeAttempt(state, browserBinding),
      store.consumeAttempt(state, browserBinding)
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
  })

  test('checks the browser binding before GETDEL and leaves a mismatch available', async () => {
    const store = createAttemptStore({ redisClient })
    await store.storeAttempt(state, attempt)

    await expect(
      store.consumeAttempt(state, 'E'.repeat(43))
    ).resolves.toBeNull()
    expect(redisClient.get).toHaveBeenCalledOnce()
    expect(redisClient.getdel).not.toHaveBeenCalled()
    await expect(store.consumeAttempt(state, browserBinding)).resolves.toEqual(
      attempt
    )
  })

  test('fails closed when Redis storage, lookup or consumption fails', async () => {
    const store = createAttemptStore({ redisClient })
    redisClient.set.mockRejectedValueOnce(new Error('Redis unavailable'))
    await expect(store.storeAttempt(state, attempt)).rejects.toThrow(
      'Redis unavailable'
    )

    redisClient.get.mockRejectedValueOnce(new Error('Redis unavailable'))
    await expect(store.consumeAttempt(state, browserBinding)).rejects.toThrow(
      'Redis unavailable'
    )

    await store.storeAttempt(state, attempt)
    redisClient.getdel.mockRejectedValueOnce(new Error('Redis unavailable'))
    await expect(store.consumeAttempt(state, browserBinding)).rejects.toThrow(
      'Redis unavailable'
    )
  })

  test('uses the in-memory store in test mode and expires attempts after ten minutes', async () => {
    config.set('session.cache.engine', 'memory')
    vi.useFakeTimers()
    const store = createAttemptStore()

    await expect(store.storeAttempt(state, attempt)).resolves.toBe(true)
    await expect(store.storeAttempt(state, attempt)).resolves.toBe(false)
    await expect(store.consumeAttempt(state, browserBinding)).resolves.toEqual(
      attempt
    )
    await expect(
      store.consumeAttempt(state, browserBinding)
    ).resolves.toBeNull()

    await store.storeAttempt(state, attempt)
    vi.advanceTimersByTime(600_001)
    await expect(
      store.consumeAttempt(state, browserBinding)
    ).resolves.toBeNull()
  })

  test('allows in-memory storage in explicit local development mode', () => {
    config.set('session.cache.engine', 'memory')
    config.set('isDevelopment', true)
    config.set('isTest', false)

    expect(() => createAttemptStore()).not.toThrow()
  })

  test.each(['fictional-cdp-version', ''])(
    'rejects in-memory storage when SERVICE_VERSION is %j',
    (serviceVersion) => {
      config.set('session.cache.engine', 'memory')
      config.set('serviceVersion', serviceVersion)

      expect(() => createAttemptStore()).toThrow(
        'In-memory OIDC attempt storage is only allowed in local development or tests'
      )
    }
  )

  test('rejects in-memory storage when the environment is unknown', () => {
    config.set('session.cache.engine', 'memory')
    config.set('isTest', false)
    config.set('isDevelopment', false)

    expect(() => createAttemptStore()).toThrow(
      'In-memory OIDC attempt storage is only allowed in local development or tests'
    )
  })

  test('rejects in-memory storage in production even if development is enabled', () => {
    config.set('session.cache.engine', 'memory')
    config.set('isDevelopment', true)
    config.set('isTest', false)
    config.set('isProduction', true)

    expect(() => createAttemptStore()).toThrow(
      'In-memory OIDC attempt storage is only allowed in local development or tests'
    )
  })

  test('rejects invalid attempts and malformed stored attempts', async () => {
    const store = createAttemptStore({ redisClient })
    await expect(store.storeAttempt('', attempt)).rejects.toThrow(
      'Invalid OIDC state'
    )
    await expect(
      store.storeAttempt(state, { ...attempt, browserBinding: 'raw-value' })
    ).rejects.toThrow('OIDC login attempt is invalid')
    await expect(
      store.storeAttempt(state, {
        ...attempt,
        returnUrl: 'https://evil.example'
      })
    ).rejects.toThrow('OIDC login attempt is invalid')
    redisClient.get.mockResolvedValueOnce('[]')
    await expect(store.consumeAttempt(state, browserBinding)).rejects.toThrow(
      'Stored OIDC login attempt is invalid'
    )
  })

  test('rejects missing and malformed browser bindings without Redis access', async () => {
    const store = createAttemptStore({ redisClient })

    await expect(store.consumeAttempt(state)).resolves.toBeNull()
    await expect(
      store.consumeAttempt(state, 'not-a-binding')
    ).resolves.toBeNull()
    expect(redisClient.get).not.toHaveBeenCalled()
    expect(redisClient.getdel).not.toHaveBeenCalled()
  })

  test('requires an application-owned Redis client in Redis mode', () => {
    expect(() => createAttemptStore()).toThrow(
      'Redis client is required for OIDC attempt storage'
    )
  })
})
