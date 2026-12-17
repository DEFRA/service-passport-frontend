import process from 'node:process'

import { createServer } from '../../server.js'
import { config } from '#/config/config.js'

export function registerShutdownHandlers(server, processEvents = process) {
  let shutdownPromise

  function removeSignalHandlers() {
    processEvents.off('SIGTERM', handleSignal)
    processEvents.off('SIGINT', handleSignal)
  }

  function stopServer() {
    shutdownPromise ??= Promise.resolve()
      .then(() => server.stop())
      .finally(removeSignalHandlers)
    return shutdownPromise
  }

  function handleSignal() {
    stopServer().catch((error) => {
      server.logger.error('Failed to stop server after shutdown signal')
      server.logger.error(error)
      processEvents.exitCode = 1
    })
  }

  processEvents.on('SIGTERM', handleSignal)
  processEvents.on('SIGINT', handleSignal)

  return stopServer
}

async function startServer() {
  const server = await createServer()
  try {
    await server.start()
  } catch (error) {
    try {
      await server.stop()
    } catch (stopError) {
      throw new AggregateError(
        [error, stopError],
        'Server startup and shutdown failed'
      )
    }
    throw error
  }

  server.logger.info('Server started successfully')
  server.logger.info(
    `Access your frontend on http://localhost:${config.get('port')}`
  )

  return server
}

export { startServer }
