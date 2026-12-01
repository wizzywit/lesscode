export type PathClass = 'source' | 'test' | 'excluded'

export interface SizeConfig {
  excluded: string[]
  tests: string[]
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
  tests: ['**/*.test.ts?(x)', '**/*.spec.ts?(x)', '**/__tests__/**', 'tests/**'],
}
