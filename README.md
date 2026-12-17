# service-passport-frontend

[![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=DEFRA_service-passport-frontend&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=DEFRA_service-passport-frontend)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=DEFRA_service-passport-frontend&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=DEFRA_service-passport-frontend)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=DEFRA_service-passport-frontend&metric=coverage)](https://sonarcloud.io/summary/new_code?id=DEFRA_service-passport-frontend)

Core delivery platform Node.js Frontend Template.

## The prototype

Service Passport is a prototype for research. It plans the approvals a Defra service needs before it goes live and links to each decision. Every service, date and decision in it is example data.

Local development defaults to a fixed fictional user. Deployed sign-in uses
Service Passport's custom OIDC flow with Entra ID. Client-secret authentication
is the default, with federated client authentication also supported. Copy
`.env.example` to `.env` to select local authentication or configure Entra.
Prototype controls on the passport and step pages stand in for time passing and
for the teams that decide.

### Dashboard example

The Dashboard navigation tab opens `/dashboard`, an INS example independent of
the passport set-up session. It defaults to the senior leader view. Use
`?view=delivery&journey=plants` for the delivery view; journey identifiers are
`live-animals`, `plants` and `fish-import-service`. The switches work without
JavaScript. `/dashboard/route` lists the example route and keeps the selected view
and journey in its back link. Authenticated sign-in preserves the view and journey
from a dashboard link. The existing `/calendar` remains available but is
not linked from the main navigation.

[Dashboard stub data](src/server/data/dashboard.json) holds the service, three
journeys, eleven ordered route steps, eight stamps, status labels, waits and
questions. Card counts come from stamps; Approved with conditions counts as
approved. The next-gate card gets its pack status from the stamp for the gate's
`requiredStepId`, rather than a separate status description. Route steps are not
themselves stamps. The full route shows all eleven
steps, including the conditional AI record, whose applicability is to confirm.
Route order, owners, the next gate, per-journey platform review, accessibility
review and the proposed AI use are examples to confirm, not recorded decisions.
The architect question about the In progress status is shown on both views.

- [Requirements](#requirements)
  - [Node.js](#nodejs)
- [Server-side Caching](#server-side-caching)
- [Redis](#redis)
- [Local Development](#local-development)
  - [Setup](#setup)
  - [Development](#development)
  - [Production](#production)
  - [Production authentication security](#production-authentication-security)
  - [Npm scripts](#npm-scripts)
  - [Update dependencies](#update-dependencies)
  - [Formatting](#formatting)
    - [Windows prettier issue](#windows-prettier-issue)
- [Docker](#docker)
  - [Development image](#development-image)
  - [Production image](#production-image)
  - [Docker Compose](#docker-compose)
  - [Dependabot](#dependabot)
  - [SonarCloud](#sonarcloud)
- [Licence](#licence)
  - [About the licence](#about-the-licence)

## Requirements

### Node.js

Please install Node Version Manager [nvm](https://github.com/creationix/nvm)

To use the correct version of Node.js for this application, via nvm:

```bash
cd service-passport-frontend
nvm use
```

## Server-side Caching

We use Catbox for server-side caching. By default the service will use CatboxRedis when deployed and CatboxMemory for
local development.
You can override the default behaviour by setting the `SESSION_CACHE_ENGINE` environment variable to either `redis` or
`memory`.

Please note: CatboxMemory (`memory`) is _not_ suitable for production use! The cache will not be shared between each
instance of the service and it will not persist between restarts.

## Redis

Redis is an in-memory key-value store. Every instance of a service has access to the same Redis key-value store similar
to how services might have a database (or MongoDB). All frontend services are given access to a namespaced prefixed that
matches the service name. e.g. `my-service` will have access to everything in Redis that is prefixed with `my-service`.

If your service does not require a session cache to be shared between instances or if you don't require Redis, you can
disable setting `SESSION_CACHE_ENGINE=false` or changing the default value in `src/config/index.js`.

## Proxy

We are using forward-proxy which is set up by default. Services are automatically configured with the proxy environment variables when deployed.

Node.js 24 uses these variables to route outbound HTTP(S) requests through the proxy:

NODE_USE_ENV_PROXY=1
HTTPS_PROXY=...
NO_PROXY=...

No additional proxy configuration is required in the service.

## Local Development

### Setup

Install application dependencies:

```bash
npm install
```

### Git hooks

Install git hooks (optional)

```bash
npm run git:hooks
```

### Development

To run the application in `development` mode run:

```bash
npm run dev
```

### Production

To mimic the application running in `production` mode locally run:

```bash
npm start
```

### Production authentication security

Production requires an explicitly configured `SESSION_COOKIE_PASSWORD` of at
least 32 characters. Do not use the development default. Production session
cookies must be secure; do not set `SESSION_COOKIE_SECURE` to `false`.

When Entra authentication is enabled, configure `ENTRA_TENANT_ID`,
`ENTRA_CLIENT_ID`, `ENTRA_AUTHORITY_HOST` and
`ENTRA_REDIRECT_HOST`. The authority and redirect settings must be absolute
HTTP(S) URLs without embedded credentials; both must use HTTPS in production.
HTTP localhost URLs are not a production exception. Local fake-user
authentication does not require Entra settings.

Entra returns authorization responses by form POST to `/login/callback`; GET
callbacks are not supported. Register the exact callback URI as a Web redirect
URI in Entra and ensure ingress permits form POSTs without logging callback
bodies. Each login attempt's state, nonce, PKCE verifier and return URL are held
in a short-lived, sealed Hapi state cookie using `SameSite=None; Secure;
HttpOnly`. Starting another sign-in in the same browser replaces the pending
attempt. Real Entra sign-in therefore requires a browser-compatible HTTPS
setup, including during local testing. Only this callback is exempt from Crumb;
local fictional-user sign-in and logout retain CSRF protection.

Signing out of Service Passport clears its authentication and journey session
data. It does not sign the user out of Entra. In the same browser, signing in
again requires an explicit choice; an existing Entra session may then sign the
user in without another prompt. Expired sessions are not renewed automatically.
Protected form submissions return an error rather than replaying the submitted
action after sign-in.

`ENTRA_CLIENT_AUTH` defaults to `secret`, which requires `ENTRA_CLIENT_SECRET`.
The alternative, `federated`, uses AWS STS and the settings
`ENTRA_FEDERATED_AUDIENCE` (default `service_passport_frontend`),
`ENTRA_FEDERATED_DURATION_SECONDS` (default 300), and
`ENTRA_FEDERATED_EARLY_REFRESH_MS` (default 60000). The configured audience,
STS issuer and task-role identity must match the Entra federated credential,
and the task role must be permitted to call STS `GetWebIdentityToken`.
The federated client-credentials helper is connected to the OIDC login flow.
Client-secret authentication remains the default; select `federated` to use the
AWS STS-backed authentication method.

### Npm scripts

All available Npm scripts can be seen in [package.json](./package.json)
To view them in your command line run:

```bash
npm run
```

### Update dependencies

To update dependencies use [npm-check-updates](https://github.com/raineorshine/npm-check-updates):

> The following script is a good start. Check out all the options on
> the [npm-check-updates](https://github.com/raineorshine/npm-check-updates)

```bash
ncu --interactive --format group
```

### Formatting

#### Windows prettier issue

If you are having issues with formatting of line breaks on Windows update your global git config by running:

```bash
git config --global core.autocrlf false
```

## Docker

### Development image

> [!TIP]
> For Apple Silicon users, you may need to add `--platform linux/amd64` to the `docker run` command to ensure
> compatibility fEx: `docker build --platform=linux/arm64 --no-cache --tag service-passport-frontend`

Build:

```bash
docker build --target development --no-cache --tag service-passport-frontend:development .
```

Run:

```bash
docker run -p 3000:3000 service-passport-frontend:development
```

### Production image

Build:

```bash
docker build --no-cache --tag service-passport-frontend .
```

Run:

```bash
docker run -p 3000:3000 service-passport-frontend
```

### Docker Compose

A local environment with:

- Floci (replacing Localstack) for AWS services (S3, SQS)
- Redis
- MongoDB
- This service.
- A commented out backend example.

Compose builds the frontend from the Dockerfile's development stage and runs it
in development mode. Local fake-user authentication is enabled by default and
does not require Entra credentials. The frontend is available at
`http://localhost:3000`; Compose does not publish the Node.js inspector port.

```bash
docker compose up --build -d
```

### Dependabot

We have added an example dependabot configuration file to the repository. You can enable it by renaming
the [.github/example.dependabot.yml](.github/example.dependabot.yml) to `.github/dependabot.yml`

### SonarCloud

Instructions for setting up SonarCloud can be found in [sonar-project.properties](./sonar-project.properties).

## Licence

THIS INFORMATION IS LICENSED UNDER THE CONDITIONS OF THE OPEN GOVERNMENT LICENCE found at:

<http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3>

The following attribution statement MUST be cited in your products and applications when using this information.

> Contains public sector information licensed under the Open Government license v3

### About the licence

The Open Government Licence (OGL) was developed by the Controller of Her Majesty's Stationery Office (HMSO) to enable
information providers in the public sector to license the use and re-use of their information under a common open
licence.

It is designed to encourage use and re-use of information freely and flexibly, with only a few conditions.
