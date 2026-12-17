const localOrigin = 'https://service-passport.invalid'
const authenticationPath = /^\/(?:login(?:\/|$)|logout(?:\/|$))/i

function hasControlCharacters(value) {
  return [...value].some((character) => {
    const code = character.charCodeAt(0)
    return code <= 31 || code === 127
  })
}

export function isSafeRedirect(url) {
  if (
    typeof url !== 'string' ||
    url.length === 0 ||
    url.length > 2000 ||
    !url.startsWith('/') ||
    url.startsWith('//') ||
    url.includes('\\') ||
    hasControlCharacters(url)
  ) {
    return false
  }

  try {
    const decodedUrl = decodeURIComponent(url)
    if (hasControlCharacters(decodedUrl) || /\s/u.test(url)) {
      return false
    }

    const destination = new URL(url, localOrigin)
    const pathname = decodeURIComponent(destination.pathname)

    return (
      destination.origin === localOrigin &&
      !pathname.startsWith('//') &&
      !pathname.includes('\\') &&
      !authenticationPath.test(pathname)
    )
  } catch {
    return false
  }
}
