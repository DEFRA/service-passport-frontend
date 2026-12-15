import { config } from '#/config/config.js'

import {
  loginCallbackController,
  loginController,
  localLoginController,
  logoutController
} from './controller.js'

export const login = {
  plugin: {
    name: 'login',
    register(server) {
      const routes = [
        {
          method: 'GET',
          path: '/login',
          options: { auth: false },
          ...loginController
        },
        {
          method: 'POST',
          path: '/logout',
          options: { auth: 'session' },
          handler: logoutController.handler
        }
      ]

      if (config.get('auth.provider') === 'entra') {
        routes.push({
          method: 'POST',
          path: '/login/callback',
          ...loginCallbackController
        })
      } else {
        routes.push({
          method: 'POST',
          path: '/login/local',
          options: { auth: false },
          handler: localLoginController.handler
        })
      }

      server.route(routes)
    }
  }
}
