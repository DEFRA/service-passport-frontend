import { EventEmitter } from 'node:events'
import { vi } from 'vitest'

import hapi from '@hapi/hapi'
import { statusCodes } from '#/server/common/constants/status-codes.js'

describe('#startServer', () => {
  let createServerSpy
  let hapiServerSpy
  let startServerImport
  let createServerImport

  beforeAll(async () => {
    vi.stubEnv('PORT', '3097')

    createServerImport = await import('#/server/server.js')
    startServerImport = await import('#/server/common/helpers/start-server.js')

    createServerSpy = vi.spyOn(createServerImport, 'createServer')
    hapiServerSpy = vi.spyOn(hapi, 'server')
  })

  afterAll(() => {
    vi.unstubAllEnvs()
  })

  describe('When server starts', () => {
    let server

    afterAll(async () => {
      await server.stop({ timeout: 0 })
    })

    test('Should start up server as expected', async () => {
      server = await startServerImport.startServer()

      expect(createServerSpy).toHaveBeenCalled()
      expect(hapiServerSpy).toHaveBeenCalled()

      const { result, statusCode } = await server.inject({
        method: 'GET',
        url: '/health'
      })

      expect(result).toEqual({ message: 'success' })
      expect(statusCode).toBe(statusCodes.ok)
    })
  })

  describe('When server start fails', () => {
    test('Should log failed startup message', async () => {
      createServerSpy.mockRejectedValueOnce(new Error('Server failed to start'))

      await expect(startServerImport.startServer()).rejects.toThrow(
        'Server failed to start'
      )
    })

    test('Should stop the server and release resources when startup fails', async () => {
      const startError = new Error('Server failed to start')
      const server = {
        start: vi.fn().mockRejectedValue(startError),
        stop: vi.fn().mockResolvedValue(),
        logger: { info: vi.fn() }
      }
      createServerSpy.mockResolvedValueOnce(server)

      await expect(startServerImport.startServer()).rejects.toBe(startError)

      expect(server.stop).toHaveBeenCalledOnce()
    })
  })

  describe('When shutdown signals are received', () => {
    test('Should stop once for repeated SIGTERM and SIGINT signals', async () => {
      const signalEvents = new EventEmitter()
      const server = {
        stop: vi.fn().mockResolvedValue(),
        logger: { error: vi.fn() }
      }
      const stopServer = startServerImport.registerShutdownHandlers(
        server,
        signalEvents
      )

      signalEvents.emit('SIGTERM')
      signalEvents.emit('SIGINT')
      await stopServer()

      expect(server.stop).toHaveBeenCalledOnce()
      expect(signalEvents.listenerCount('SIGTERM')).toBe(0)
      expect(signalEvents.listenerCount('SIGINT')).toBe(0)
    })
  })
})
