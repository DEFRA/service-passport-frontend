import { createHash, randomBytes } from 'node:crypto'

import Boom from '@hapi/boom'
import Jwt from '@hapi/jwt'
import JwksRsa from 'jwks-rsa'

import { config } from '#/config/config.js'
import { getClientAuthParams } from '../client-credentials.js'

const callbackPath = '/login/callback'
const requestTimeoutMs = 5000
const authenticationFailed = 'Authentication failed'
const authenticationUnavailable = 'Authentication service unavailable'

let jwksClient
let jwksUri

function getSettings() {
  const { authorityHost, tenantId, clientId, redirectHost } =
    config.get('auth.entra')
  const authority = authorityHost.replace(/\/+$/, '')
  return {
    clientId,
    tenantUrl: `${authority}/${encodeURIComponent(tenantId)}`,
    issuer: `${authority}/${tenantId}/v2.0`,
    redirectUri: new URL(callbackPath, redirectHost).toString()
  }
}

function randomValue() {
  return randomBytes(32).toString('base64url')
}

function buildAuthorizationRequest() {
  const { clientId, tenantUrl, redirectUri } = getSettings()
  const state = randomValue()
  const nonce = randomValue()
  const codeVerifier = randomValue()
  const url = new URL(`${tenantUrl}/oauth2/v2.0/authorize`)
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    response_mode: 'form_post',
    redirect_uri: redirectUri,
    scope: 'openid profile email',
    state,
    nonce,
    code_challenge: createHash('sha256')
      .update(codeVerifier)
      .digest('base64url'),
    code_challenge_method: 'S256'
  }).toString()

  return { url: url.toString(), state, nonce, codeVerifier }
}

async function exchangeCode(params) {
  const { code, codeVerifier } = params ?? {}
  if (
    typeof code !== 'string' ||
    !code.trim() ||
    typeof codeVerifier !== 'string' ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)
  ) {
    throw Boom.unauthorized(authenticationFailed)
  }

  const { clientId, tenantUrl, redirectUri } = getSettings()
  let clientAuth
  try {
    clientAuth = await getClientAuthParams()
  } catch {
    throw Boom.badGateway(authenticationUnavailable)
  }

  let response
  try {
    response = await fetch(`${tenantUrl}/oauth2/v2.0/token`, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
        ...clientAuth
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(requestTimeoutMs)
    })
  } catch {
    throw Boom.badGateway(authenticationUnavailable)
  }

  if (response.redirected) {
    throw Boom.badGateway(authenticationUnavailable)
  }
  if (!response.ok) {
    if (response.status >= 400 && response.status < 500) {
      throw Boom.unauthorized(authenticationFailed)
    }
    throw Boom.badGateway(authenticationUnavailable)
  }

  let tokens
  try {
    tokens = await response.json()
  } catch {
    throw Boom.badGateway(authenticationUnavailable)
  }
  if (
    !tokens ||
    typeof tokens !== 'object' ||
    Array.isArray(tokens) ||
    typeof tokens.id_token !== 'string' ||
    !tokens.id_token.trim() ||
    typeof tokens.access_token !== 'string' ||
    !tokens.access_token.trim() ||
    typeof tokens.token_type !== 'string' ||
    tokens.token_type.toLowerCase() !== 'bearer' ||
    (tokens.expires_in !== undefined &&
      (!Number.isFinite(tokens.expires_in) || tokens.expires_in < 0)) ||
    (tokens.refresh_token !== undefined &&
      (typeof tokens.refresh_token !== 'string' ||
        !tokens.refresh_token.trim()))
  ) {
    throw Boom.badGateway(authenticationUnavailable)
  }
  return tokens
}

async function fetchJwks(uri) {
  const response = await fetch(uri, {
    redirect: 'error',
    signal: AbortSignal.timeout(requestTimeoutMs)
  })
  if (!response.ok || response.redirected) {
    throw new Error('Signing key service unavailable')
  }
  return response.json()
}

async function verifyIdToken(idToken, params) {
  const { nonce } = params ?? {}
  const { clientId, tenantUrl, issuer } = getSettings()
  let artifacts
  try {
    if (typeof idToken !== 'string' || typeof nonce !== 'string' || !nonce) {
      throw new Error('Missing token or nonce')
    }
    artifacts = Jwt.token.decode(idToken)
    const { alg, kid } = artifacts.decoded.header
    if (alg !== 'RS256' || typeof kid !== 'string' || !kid.trim()) {
      throw new Error('Invalid token header')
    }
  } catch {
    throw Boom.unauthorized(authenticationFailed)
  }

  const keyUri = `${tenantUrl}/discovery/v2.0/keys`
  if (!jwksClient || jwksUri !== keyUri) {
    jwksClient = JwksRsa({
      jwksUri: keyUri,
      cache: true,
      rateLimit: true,
      fetcher: fetchJwks
    })
    jwksUri = keyUri
  }

  let signingKey
  try {
    signingKey = await jwksClient.getSigningKey(artifacts.decoded.header.kid)
  } catch (error) {
    if (error?.name === 'SigningKeyNotFoundError') {
      throw Boom.unauthorized(authenticationFailed)
    }
    throw Boom.badGateway(authenticationUnavailable)
  }

  try {
    const payload = artifacts.decoded.payload
    if (
      !Number.isFinite(payload.exp) ||
      !Number.isFinite(payload.iat) ||
      payload.iat > Math.floor(Date.now() / 1000) + 60 ||
      typeof payload.sub !== 'string' ||
      !payload.sub.trim() ||
      (Array.isArray(payload.aud) &&
        (payload.aud.some((audience) => typeof audience !== 'string') ||
          (payload.aud.length > 1 && payload.azp !== clientId))) ||
      (payload.azp !== undefined && payload.azp !== clientId)
    ) {
      throw new Error('Invalid token claims')
    }
    Jwt.token.verifySignature(artifacts, {
      key: signingKey.getPublicKey(),
      algorithm: 'RS256'
    })
    Jwt.token.verifyPayload(artifacts, { iss: issuer, aud: clientId })
    if (payload.nonce !== nonce) {
      throw new Error('Invalid token nonce')
    }
    return payload
  } catch {
    throw Boom.unauthorized(authenticationFailed)
  }
}

export { buildAuthorizationRequest, exchangeCode, verifyIdToken }
