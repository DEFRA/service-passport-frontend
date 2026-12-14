import inert from '@hapi/inert'

import { journey } from '../routes/journey/index.js'
import { dashboard } from '../routes/dashboard/index.js'
import { login } from '../routes/login/index.js'
import { health } from '../routes/health/index.js'
import { cookies } from '../routes/cookies/controller.js'
import { serveStaticFiles } from './serve-static-files.js'
import { config } from '#/config/config.js'

export const router = {
  plugin: {
    name: 'router',
    async register(server) {
      await server.register([inert])
      // Health-check route. Used by platform to check if service is running, do not remove!
      await server.register([health])
      // Cookie consent & policy page
      await server.register([cookies])

      // Application specific routes, add your own routes here
      await server.register([login, journey, dashboard])

      // Static assets
      if (config.get('isProduction') || config.get('isTest')) {
        server.register(serveStaticFiles)
      }
    }
  }
}
