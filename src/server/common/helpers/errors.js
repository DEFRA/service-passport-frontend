import { statusCodes } from '../constants/status-codes.js'

const problem = {
  title: 'Sorry, there is a problem with the service',
  message: 'Try again later.'
}
const authenticationCallbackPath = '/login/callback'

/** Titles and text from the GOV.UK error page patterns. */
function errorPage(statusCode) {
  switch (statusCode) {
    case statusCodes.notFound:
      return { title: 'Page not found', notFound: true }
    // Only @hapi/crumb answers 403 here, when a form's token is missing or
    // out of date, usually because the session expired mid-form.
    case statusCodes.forbidden:
      return {
        title: 'Your session timed out',
        message: 'Go back, reload the page and try again.'
      }
    case statusCodes.unauthorized:
      return {
        title: 'You need to sign in to see this page',
        message: 'Sign in, then try again.'
      }
    default:
      return problem
  }
}

export function catchAll(request, h) {
  const { response } = request

  if (!('isBoom' in response)) {
    return h.continue
  }

  const statusCode = response.output.statusCode
  const page = errorPage(statusCode)

  if (statusCode >= statusCodes.internalServerError) {
    if (request.path === authenticationCallbackPath) {
      const traceId = request.getTraceId?.()
      request.server.logger.error(
        {
          category: 'authentication_callback_failure',
          statusCode,
          ...(traceId ? { trace: { id: traceId } } : {})
        },
        'Authentication callback failed'
      )
    } else {
      request.logger.error(response?.stack)
    }
  }

  return h
    .view('error/index', {
      pageTitle: page.title,
      heading: page.title,
      message: page.message,
      notFound: Boolean(page.notFound)
    })
    .code(statusCode)
}
