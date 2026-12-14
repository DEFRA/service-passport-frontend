import process from 'node:process'

import {
  registerShutdownHandlers,
  startServer
} from '#/server/common/helpers/start-server.js'
import { createLogger } from '#/server/common/helpers/logging/logger.js'

const server = await startServer()
registerShutdownHandlers(server)

process.on('unhandledRejection', (error) => {
  const logger = createLogger()
  logger.info('Unhandled rejection')
  logger.error(error)
  process.exitCode = 1
})
