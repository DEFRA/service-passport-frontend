import Https from 'node:https'

import { GetWebIdentityTokenCommand, STSClient } from '@aws-sdk/client-sts'

import { config } from '#/config/config.js'

const clientAssertionType =
  'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'

let federatedCredentials

async function getClientAuthParams() {
  if (config.get('auth.entra.clientAuth') === 'secret') {
    const clientSecret = config.get('auth.entra.clientSecret')
    if (!clientSecret.trim()) {
      throw new Error(
        'ENTRA_CLIENT_SECRET must be set for secret authentication'
      )
    }
    return { client_secret: clientSecret }
  }

  federatedCredentials ??= new FederatedCredentials()
  return {
    client_assertion_type: clientAssertionType,
    client_assertion: await federatedCredentials.getToken()
  }
}

class FederatedCredentials {
  #token
  #expiresAt = 0
  #pending

  constructor() {
    const { audience, durationSeconds, earlyRefreshMs } = config.get(
      'auth.entra.federated'
    )
    this.audience = audience
    this.durationSeconds = durationSeconds
    this.earlyRefreshMs = earlyRefreshMs
    this.client = new STSClient({
      requestHandler: { httpsAgent: Https.globalAgent }
    })
  }

  async getToken() {
    if (this.#token && Date.now() + this.earlyRefreshMs < this.#expiresAt) {
      return this.#token
    }
    this.#pending ??= this.#fetchToken().finally(() => {
      this.#pending = undefined
    })
    return this.#pending
  }

  async #fetchToken() {
    const { WebIdentityToken, Expiration } = await this.client.send(
      new GetWebIdentityTokenCommand({
        Audience: [this.audience],
        SigningAlgorithm: 'RS256',
        DurationSeconds: this.durationSeconds
      })
    )
    if (!WebIdentityToken) {
      throw new Error('STS returned no web identity token')
    }
    const expiresAt = Expiration?.getTime()
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw new Error('STS returned an invalid web identity token expiration')
    }
    this.#token = WebIdentityToken
    this.#expiresAt = expiresAt
    return WebIdentityToken
  }
}

export { getClientAuthParams }
