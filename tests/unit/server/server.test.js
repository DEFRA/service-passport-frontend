import { beforeEach, describe, expect, test, vi } from 'vitest'

import { config } from '#/config/config.js'
import { createServer } from '#/server/server.js'

const { hapiServer, hapiServerFactory, createCacheEngineMock } = vi.hoisted(
  () => {
    const hapiServer = {
      app: {},
      ext: vi.fn(),
      register: vi.fn()
    }
    return {
      hapiServer,
      hapiServerFactory: vi.fn(() => hapiServer),
      createCacheEngineMock: vi.fn()
    }
  }
)

vi.mock('@hapi/hapi', () => ({
  default: {
    server: hapiServerFactory
  }
}))
vi.mock('#/server/common/helpers/session-cache/cache-engine.js', () => ({
  createCacheEngine: createCacheEngineMock
}))

describe('#createServer Redis lifecycle', () => {
  let cacheResources

  beforeEach(() => {
    config.set('session.cache.engine', 'redis')
    cacheResources = {
      engine: {},
      close: vi.fn()
    }

    hapiServer.app = {}
    hapiServer.ext.mockReset()
    hapiServer.register.mockReset().mockResolvedValue(undefined)
    hapiServerFactory.mockClear()
    createCacheEngineMock.mockReset().mockReturnValue(cacheResources)
  })

  test('uses the cache engine for Hapi sessions and closes it on post-stop', async () => {
    await createServer()

    expect(createCacheEngineMock).toHaveBeenCalledWith('redis')
    expect(hapiServer.register.mock.calls[1][0].plugin.name).toBe('auth')
    expect(hapiServer.register.mock.calls[2][0].plugin.name).toBe('router')

    const onPostStop = hapiServer.ext.mock.calls.find(
      ([event]) => event === 'onPostStop'
    )?.[1]
    expect(onPostStop).toBeTypeOf('function')

    await onPostStop()

    expect(cacheResources.close).toHaveBeenCalledOnce()
  })

  test('closes the client when server setup fails', async () => {
    hapiServer.register.mockRejectedValueOnce(new Error('Plugin setup failed'))

    await expect(createServer()).rejects.toThrow('Plugin setup failed')

    expect(cacheResources.close).toHaveBeenCalledOnce()
  })

  test('preserves memory mode without creating a Redis client', async () => {
    config.set('session.cache.engine', 'memory')

    await createServer()

    expect(createCacheEngineMock).toHaveBeenCalledWith('memory')
  })
})
