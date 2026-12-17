import hapiPino from 'hapi-pino'

import { loggerOptions } from './logger-options.js'

const pathToIgnore = (_, request) =>
  request.path.startsWith('/public') ||
  request.path === '/health' ||
  request.path === '/favicon.ico' ||
  request.path === '/login/callback'

const requestLogger = {
  plugin: hapiPino,
  options: {
    ignoreFunc: pathToIgnore,
    logPayload: false,
    logQueryParams: false,
    ...loggerOptions
  }
}

export { requestLogger }
