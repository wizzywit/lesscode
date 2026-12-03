export type PathClass = 'source' | 'test' | 'docs' | 'excluded'

export interface SizeConfig {
  readonly excluded: readonly string[]
  readonly docs: readonly string[]
  readonly tests: readonly string[]
}

export const DEFAULT_SIZE_CONFIG: SizeConfig = {
  excluded: [
    '**/pnpm-lock.yaml',
    '**/package-lock.json',
    '**/yarn.lock',
    '**/bun.lock*',
    '**/generated/**',
    '**/*.gen.ts',
    '**/__snapshots__/**',
    '**/*.snap',
  ],
  docs: ['**/*.md', '**/*.mdx'],
  tests: [
    '**/*.test.ts?(x)',
    '**/*.spec.ts?(x)',
    '**/*.{test,spec}.{ts,tsx,js,jsx,mjs,cjs,mts,cts}',
    '**/__tests__/**',
    '**/__mocks__/**',
    'tests/**',
    '**/tests/**',
    '**/test/**',
  ],
}
