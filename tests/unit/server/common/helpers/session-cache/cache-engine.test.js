import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { Engine as CatboxRedis } from '@hapi/catbox-redis'
import { Engine as CatboxMemory } from '@hapi/catbox-memory'

import { createCacheEngine } from '#/server/common/helpers/session-cache/cache-engine.js'
import { buildRedisClient } from '#/server/common/helpers/redis-client.js'
import { config } from '#/config/config.js'

const mockLoggerInfo = vi.fn()
const mockLoggerError = vi.fn()

vi.mock('#/server/common/helpers/redis-client.js', () => ({
  buildRedisClient: vi.fn()
}))
vi.mock('@hapi/catbox-redis')
vi.mock('@hapi/catbox-memory')
vi.mock('#/server/common/helpers/logging/logger.js', () => ({
  createLogger: () => ({
    info: (...args) => mockLoggerInfo(...args),
    error: (...args) => mockLoggerError(...args)
  })
}))

describe('#createCacheEngine', () => {
  let redisClient

  beforeEach(() => {
    config.set('isProduction', false)
    redisClient = {
      status: 'ready',
      quit: vi.fn(async () => 'OK'),
      disconnect: vi.fn()
    }
    buildRedisClient.mockReturnValue(redisClient)
  })

  afterEach(() => {
    config.set('isProduction', false)
    vi.clearAllMocks()
  })

  test('shares one Redis client with Catbox without exposing it to the application', () => {
    const cacheResources = createCacheEngine('redis')

    expect(buildRedisClient).toHaveBeenCalledOnce()
    expect(CatboxRedis).toHaveBeenCalledWith({ client: redisClient })
    expect(cacheResources).not.toHaveProperty('redisClient')
    expect(cacheResources.engine).toBeInstanceOf(CatboxRedis)
    expect(mockLoggerInfo).toHaveBeenCalledWith('Using Redis session cache')
  })

  test('closes the Redis client once when close is called more than once', async () => {
    const cacheResources = createCacheEngine('redis')

    await Promise.all([cacheResources.close(), cacheResources.close()])

    expect(redisClient.quit).toHaveBeenCalledOnce()
    expect(redisClient.disconnect).not.toHaveBeenCalled()
  })

  test('disconnects when graceful Redis shutdown fails', async () => {
    const cacheResources = createCacheEngine('redis')
    redisClient.quit.mockRejectedValueOnce(new Error('Shutdown failed'))

    await expect(cacheResources.close()).rejects.toThrow('Shutdown failed')

    expect(redisClient.disconnect).toHaveBeenCalledOnce()
  })

  test('uses the in-memory cache without creating a Redis client', async () => {
    const cacheResources = createCacheEngine('memory')

    expect(CatboxMemory).toHaveBeenCalledOnce()
    expect(cacheResources).not.toHaveProperty('redisClient')
    expect(buildRedisClient).not.toHaveBeenCalled()

    await cacheResources.close()

    expect(redisClient.quit).not.toHaveBeenCalled()
  })

  test('logs when the in-memory cache is selected in production', () => {
    config.set('isProduction', true)

    createCacheEngine('memory')

    expect(mockLoggerError).toHaveBeenCalledWith(
      'Catbox Memory is for local development only, it should not be used in production!'
    )
  })
})
