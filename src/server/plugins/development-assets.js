import { finished } from 'node:stream/promises'

import { notFound } from '@hapi/boom'

const mountPath = '/public'

export const developmentAssets = {
  plugin: {
    name: 'development-assets',
    register(server, { middleware }) {
      server.route({
        method: 'GET',
        path: `${mountPath}/{param*}`,
        options: { auth: false },
        handler: async (request, h) => {
          const { req, res } = request.raw
          const originalUrl = req.url
          req.originalUrl ??= originalUrl
          req.url = req.url.slice(mountPath.length) || '/'
          if (!req.url.startsWith('/')) {
            req.url = `/${req.url}`
          }

          try {
            const responseFinished = finished(res).then(() => false)
            const nextCalled = new Promise((resolve, reject) => {
              middleware(req, res, (error) => {
                if (error) {
                  reject(error)
                } else {
                  resolve(true)
                }
              })
            })

            if (await Promise.race([responseFinished, nextCalled])) {
              throw notFound()
            }

            return h.abandon
          } finally {
            req.url = originalUrl
          }
        }
      })
    }
  }
}
