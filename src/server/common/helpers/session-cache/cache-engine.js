import { Engine as CatboxRedis } from '@hapi/catbox-redis'
import { Engine as CatboxMemory } from '@hapi/catbox-memory'

import { createLogger } from '../logging/logger.js'
import { buildRedisClient } from '../redis-client.js'
import { config } from '#/config/config.js'

export function createCacheEngine(engine) {
  const logger = createLogger()
  let redisClient = null
  let cacheEngine
  let closePromise

  if (engine === 'redis') {
    logger.info('Using Redis session cache')
    redisClient = buildRedisClient(config.get('redis'))
    cacheEngine = new CatboxRedis({ client: redisClient })
  } else {
    if (config.get('isProduction')) {
      logger.error(
        'Catbox Memory is for local development only, it should not be used in production!'
      )
    }

    logger.info('Using Catbox Memory session cache')
    cacheEngine = new CatboxMemory()
  }

  async function close() {
    if (!redisClient || closePromise) {
      return closePromise
    }
    closePromise = (async () => {
      if (redisClient.status !== 'ready') {
        redisClient.disconnect()
        return
      }
      try {
        await redisClient.quit()
      } catch (error) {
        redisClient.disconnect()
        throw error
      }
    })()
    return closePromise
  }

  return { engine: cacheEngine, redisClient, close }
}
