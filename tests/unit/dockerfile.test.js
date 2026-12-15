import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Docker runtime configuration', () => {
  it('explicitly sets production mode in the final image stage', () => {
    const dockerfile = readFileSync(
      new URL('../../Dockerfile', import.meta.url),
      'utf8'
    )
    const finalStage = dockerfile.split(/^FROM\s+/m).at(-1)

    expect(finalStage).toMatch(/^ENV NODE_ENV=production$/m)
  })
})
