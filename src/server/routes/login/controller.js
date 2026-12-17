import Boom from '@hapi/boom'
import Joi from 'joi'

import { config } from '#/config/config.js'
import { isSafeRedirect } from '#/server/common/helpers/is-safe-redirect.js'
import { OIDC_STATE_COOKIE } from '#/server/plugins/auth.js'

const authenticationFailed = 'Authentication failed'
const authenticationUnavailable = 'Authentication service unavailable'
const statePattern = /^[A-Za-z0-9_-]{43}$/
const successPath = '/'
const localSubject = 'local-development-user'
export const signedOutCookie = 'auth-signed-out'

const state = Joi.string().pattern(statePattern).required()
const sessionState = Joi.string().max(512)
const returnUrl = Joi.string().max(2000)
const loginQuery = Joi.object({
  returnUrl,
  signIn: Joi.string().valid('1')
}).unknown(false)

const callbackPayload = Joi.alternatives()
  .try(
    Joi.object({
      code: Joi.string().min(1).max(4096).required(),
      session_state: sessionState,
      state
    }).unknown(false),
    Joi.object({
      error: Joi.string().min(1).max(256).required(),
      error_description: Joi.string().max(2048),
      error_uri: Joi.string().max(2048),
      session_state: sessionState,
      state
    }).unknown(false)
  )
  .match('one')

function getSafeReturnUrl(value) {
  return isSafeRedirect(value) ? value : successPath
}

function getSingleValidState(payload) {
  const states = Array.isArray(payload?.state)
    ? [...new Set(payload.state)]
    : [payload?.state]

  if (states.length !== 1 || typeof states[0] !== 'string') {
    return undefined
  }

  return statePattern.test(states[0]) ? states[0] : undefined
}

function getAuthSessions(server) {
  const authSessions = server.authSessions
  if (
    !authSessions ||
    typeof authSessions.beginEntra !== 'function' ||
    typeof authSessions.createEntra !== 'function' ||
    typeof authSessions.createLocal !== 'function' ||
    typeof authSessions.clear !== 'function'
  ) {
    throw Boom.badGateway(authenticationUnavailable)
  }
  return authSessions
}

async function callbackValidationFailure(request, h) {
  const callbackState = getSingleValidState(request.payload)
  if (!callbackState) {
    h.unstate(OIDC_STATE_COOKIE)
    throw Boom.badRequest(authenticationFailed)
  }

  const authSessions = getAuthSessions(request.server)
  try {
    await authSessions.createEntra(request, { state: callbackState }, h)
  } catch (error) {
    if (!error?.isBoom || error.output.statusCode !== 401) {
      throw error
    }
  }

  throw Boom.badRequest(authenticationFailed)
}

export const loginController = {
  options: {
    auth: false,
    validate: {
      query: loginQuery
    }
  },
  handler(request, h) {
    const authSessions = getAuthSessions(request.server)
    const safeReturnUrl = getSafeReturnUrl(request.query.returnUrl)
    if (config.get('auth.provider') === 'local') {
      return h.view('login/index', {
        pageTitle: 'Local sign in',
        returnUrl: safeReturnUrl
      })
    }
    if (request.state[signedOutCookie] && request.query.signIn !== '1') {
      const query = new URLSearchParams({ signIn: '1' })
      if (safeReturnUrl !== successPath) {
        query.set('returnUrl', safeReturnUrl)
      }
      return h.view('login/signed-out', {
        pageTitle: 'You have signed out',
        signInUrl: `/login?${query}`
      })
    }
    if (request.state[signedOutCookie]) {
      h.unstate(signedOutCookie)
    }
    return authSessions.beginEntra(h, safeReturnUrl)
  }
}

export const localLoginController = {
  async handler(request, h) {
    if (config.get('auth.provider') !== 'local') {
      throw Boom.forbidden(authenticationFailed)
    }

    await getAuthSessions(request.server).createLocal(request, localSubject)
    return h.redirect(getSafeReturnUrl(request.payload?.returnUrl))
  }
}

export const loginCallbackController = {
  options: {
    auth: false,
    plugins: { crumb: false },
    payload: {
      allow: 'application/x-www-form-urlencoded'
    },
    validate: {
      payload: callbackPayload,
      failAction: callbackValidationFailure
    }
  },
  async handler(request, h) {
    const authSessions = getAuthSessions(request.server)
    const { code, error, state } = request.payload

    if (error) {
      try {
        await authSessions.createEntra(request, { state }, h)
      } catch (callbackError) {
        if (!callbackError?.isBoom || callbackError.output.statusCode !== 401) {
          throw callbackError
        }
      }
      throw Boom.unauthorized(authenticationFailed)
    }

    const returnUrl = await authSessions.createEntra(
      request,
      { code, state },
      h
    )
    return h.redirect(getSafeReturnUrl(returnUrl))
  }
}

export const logoutController = {
  async handler(request, h) {
    await getAuthSessions(request.server).clear(request)
    await request.yar.reset()
    if (config.get('auth.provider') === 'entra') {
      h.state(signedOutCookie, '1')
      return h.redirect('/signed-out')
    }
    return h.redirect('/login')
  }
}

export const signedOutController = {
  handler(_request, h) {
    return h.view('login/signed-out', {
      pageTitle: 'You have signed out',
      signInUrl: '/login?signIn=1'
    })
  }
}

export { callbackPayload, callbackValidationFailure }
