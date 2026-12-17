import { describe, test, expect } from 'vitest'
import { isSafeRedirect } from '#/server/common/helpers/is-safe-redirect.js'

describe('isSafeRedirect', () => {
  test('returns true for a relative path', () => {
    expect(isSafeRedirect('/')).toBe(true)
  })

  test('returns true for a deeper relative path', () => {
    expect(isSafeRedirect('/search?q=test')).toBe(true)
  })

  test('preserves a dashboard path and query string', () => {
    expect(isSafeRedirect('/dashboard?view=delivery&journey=plants')).toBe(true)
  })

  test('returns false for an absolute URL', () => {
    expect(isSafeRedirect('https://evil.example.com')).toBe(false)
  })

  test('returns false for a protocol-relative URL', () => {
    expect(isSafeRedirect('//evil.example.com')).toBe(false)
  })

  test.each([
    '/\\evil.example.com',
    '/dashboard\\..\\login',
    '/%5cevil.example.com',
    '/%2f%2fevil.example.com'
  ])('returns false for a backslash-based path: %s', (url) => {
    expect(isSafeRedirect(url)).toBe(false)
  })

  test.each([
    '/%',
    '/dashboard?view=%ZZ',
    '/dashboard/%E0%A4%A',
    '/dashboard\n',
    '/dashboard?query=unescaped value',
    '/dashboard?query=%0A'
  ])('returns false for a malformed URL: %s', (url) => {
    expect(isSafeRedirect(url)).toBe(false)
  })

  test.each([
    '/login',
    '/login?returnUrl=/dashboard',
    '/login/callback',
    '/logout',
    '/%6cogin',
    '/login%2Fcallback',
    '/dashboard/../login'
  ])('returns false for an authentication route: %s', (url) => {
    expect(isSafeRedirect(url)).toBe(false)
  })

  test('returns false for null', () => {
    expect(isSafeRedirect(null)).toBe(false)
  })

  test('returns false for undefined', () => {
    expect(isSafeRedirect(undefined)).toBe(false)
  })

  test('returns false for empty string', () => {
    expect(isSafeRedirect('')).toBe(false)
  })

  test('returns false for non-string', () => {
    expect(isSafeRedirect(123)).toBe(false)
  })
})
