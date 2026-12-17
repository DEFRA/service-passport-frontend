import { config } from '#/config/config.js'

import {
  loginCallbackController,
  loginController,
  localLoginController,
  logoutController,
  signedOutController,
  signedOutCookie
} from './controller.js'

export const login = {
  plugin: {
    name: 'login',
    register(server) {
      server.state(signedOutCookie, {
        isHttpOnly: true,
        isSecure: config.get('session.cookie.secure'),
        isSameSite: 'Lax',
        path: '/'
      })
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
          options: { auth: { strategy: 'session', mode: 'try' } },
          handler: logoutController.handler
        },
        {
          method: 'GET',
          path: '/signed-out',
          options: { auth: false },
          handler: signedOutController.handler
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
