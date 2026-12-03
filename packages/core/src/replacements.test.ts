import { describe, expect, it } from 'vitest'
import { platformCovered, replacementsFor } from './replacements.ts'

describe('replacementsFor', () => {
  it('maps a micro utility to a native or simple replacement', () => {
    expect(replacementsFor('is-number').some((r) => r.type === 'native' || r.type === 'simple')).toBe(true)
  })

  it('resolves a documentation url', () => {
    expect(replacementsFor('left-pad')[0].url?.startsWith('https://')).toBe(true)
  })

  it('returns nothing for an unknown package', () => {
    expect(replacementsFor('react')).toEqual([])
  })

  it('does not match prototype keys', () => {
    expect(replacementsFor('constructor')).toEqual([])
    expect(replacementsFor('toString')).toEqual([])
  })
})

describe('platformCovered', () => {
  it('lists packages e18e replaces natively or with a micro utility', () => {
    // left-pad: native.json (String.prototype.padStart); is-number: micro-utilities.json (simple snippet)
    expect(platformCovered(['left-pad', 'is-number', 'react'])).toEqual(['left-pad', 'is-number'])
  })

  it('does not throw on prototype keys', () => {
    expect(platformCovered(['constructor', 'toString'])).toEqual([])
  })

  it('does not count packages that only have a third-party replacement', () => {
    expect(platformCovered(['lodash'])).toEqual([])
  })

  it('does not count packages covered only by the preferred manifest', () => {
    expect(platformCovered(['axios'])).toEqual([])
  })
})
