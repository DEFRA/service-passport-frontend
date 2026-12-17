import { vi } from 'vitest'

const mockReadFileSync = vi.fn()
const mockLoggerError = vi.fn()
const mockLoggerWarn = vi.fn()

vi.mock('node:fs', async () => {
  const nodeFs = await import('node:fs')

  return {
    ...nodeFs,
    readFileSync: () => mockReadFileSync()
  }
})
vi.mock('#/server/common/helpers/logging/logger.js', () => ({
  createLogger: () => ({ error: mockLoggerError, warn: mockLoggerWarn })
}))
vi.mock(import('#/config/config.js'), async (importOriginal) => {
  const originalModule = await importOriginal()
  return {
    config: {
      get(key) {
        if (key === 'isProduction') return true
        return originalModule.config.get(key)
      }
    }
  }
})

describe('context and cache', () => {
  beforeEach(() => {
    mockReadFileSync.mockReset()
    mockLoggerError.mockReset()
    vi.resetModules()
  })

  describe('#context', () => {
    const mockRequest = { path: '/' }

    describe('When Vite manifest file read succeeds', () => {
      let contextImport
      let contextResult

      beforeAll(async () => {
        contextImport = await import('#/config/nunjucks/context/context.js')
      })

      beforeEach(() => {
        // Return JSON string
        mockReadFileSync.mockReturnValue(`{
        "application.js": "javascripts/application.js",
        "stylesheets/application.scss": "stylesheets/application.css"
      }`)

        contextResult = contextImport.context(mockRequest)
      })

      test('Should provide expected context', () => {
        expect(contextResult).toMatchObject({
          assetPath: '/public/assets',
          breadcrumbs: [],
          authenticatedUser: null,
          getAssetPath: expect.any(Function),
          navigation: expect.arrayContaining([
            expect.objectContaining({ text: 'Passport', current: false })
          ]),
          serviceName: 'Service Passport',
          serviceUrl: '/'
        })
      })

      test('exposes the verified session display name when authenticated', () => {
        const authenticatedContext = contextImport.context({
          ...mockRequest,
          auth: {
            isAuthenticated: true,
            strategy: 'session',
            credentials: { displayName: 'Fictional User' }
          }
        })

        expect(authenticatedContext.authenticatedUser).toEqual({
          displayName: 'Fictional User'
        })
      })

      test('does not expose credentials for unauthenticated requests', () => {
        const unauthenticatedContext = contextImport.context({
          ...mockRequest,
          displayName: 'Untrusted Name',
          auth: {
            isAuthenticated: false,
            strategy: 'session',
            credentials: { displayName: 'Untrusted Credential' }
          }
        })

        expect(unauthenticatedContext.authenticatedUser).toBeNull()
      })

      test('does not expose names from a different authentication strategy', () => {
        const otherStrategyContext = contextImport.context({
          ...mockRequest,
          auth: {
            isAuthenticated: true,
            strategy: 'other',
            credentials: { displayName: 'Untrusted Strategy Name' }
          }
        })

        expect(otherStrategyContext.authenticatedUser).toBeNull()
      })

      test('uses a neutral fallback when the authenticated session has no name', () => {
        const authenticatedContext = contextImport.context({
          ...mockRequest,
          auth: {
            isAuthenticated: true,
            strategy: 'session',
            credentials: {}
          }
        })

        expect(authenticatedContext.authenticatedUser).toEqual({
          displayName: 'Signed-in user'
        })
      })

      describe('With valid asset path', () => {
        test('Should provide expected asset path', () => {
          expect(contextResult.getAssetPath('application.js')).toBe(
            '/public/application.js'
          )
        })
      })

      describe('With invalid asset path', () => {
        test('Should provide expected asset', () => {
          expect(contextResult.getAssetPath('an-image.png')).toBe(
            '/public/an-image.png'
          )
        })
      })
    })

    describe('When Vite manifest file read fails', () => {
      let contextImport

      beforeAll(async () => {
        contextImport = await import('#/config/nunjucks/context/context.js')
      })

      beforeEach(() => {
        mockReadFileSync.mockReturnValue(new Error('File not found'))

        contextImport.context(mockRequest)
      })

      test('Should log that the Vite Manifest file is not available', () => {
        expect(mockLoggerError).toHaveBeenCalledWith(
          'Vite manifest.json not found'
        )
      })
    })
  })

  describe('#context cache', () => {
    const mockRequest = { path: '/' }
    let contextResult

    describe('Vite manifest file cache', () => {
      let contextImport

      beforeAll(async () => {
        contextImport = await import('#/config/nunjucks/context/context.js')
      })

      beforeEach(() => {
        // Return JSON string
        mockReadFileSync.mockReturnValue(`{
        "application.js": "javascripts/application.js",
        "stylesheets/application.scss": "stylesheets/application.css"
      }`)

        contextResult = contextImport.context(mockRequest)
      })

      test('Should read file', () => {
        expect(mockReadFileSync).toHaveBeenCalled()
      })

      test('Should use cache', () => {
        expect(mockReadFileSync).not.toHaveBeenCalled()
      })

      test('Should provide expected context', () => {
        expect(contextResult).toMatchObject({
          assetPath: '/public/assets',
          breadcrumbs: [],
          getAssetPath: expect.any(Function),
          navigation: expect.arrayContaining([
            expect.objectContaining({ text: 'Passport', current: false })
          ]),
          serviceName: 'Service Passport',
          serviceUrl: '/'
        })
      })
    })
  })
})
