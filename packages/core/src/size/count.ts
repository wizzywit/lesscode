import picomatch from 'picomatch'
import { DEFAULT_SIZE_CONFIG, type PathClass, type SizeConfig } from './config.ts'

export interface LineCount {
  added: number
  deleted: number
}

export interface SizeCount {
  source: LineCount
  test: LineCount
  docs: LineCount
  excluded: LineCount
  pureDeletion: boolean
}

type Matcher = (path: string) => boolean
const matchers = new WeakMap<SizeConfig, { excluded: Matcher; docs: Matcher; tests: Matcher }>()

const matchersFor = (config: SizeConfig) => {
  let known = matchers.get(config)
  if (!known) {
    known = {
      excluded: picomatch([...config.excluded], { dot: true }),
      docs: picomatch([...config.docs], { dot: true }),
      tests: picomatch([...config.tests], { dot: true }),
    }
    matchers.set(config, known)
  }
  return known
}

export function classifyPath(path: string, config: SizeConfig = DEFAULT_SIZE_CONFIG): PathClass {
  const match = matchersFor(config)
  if (match.excluded(path)) return 'excluded'
  if (match.docs(path)) return 'docs'
  if (match.tests(path)) return 'test'
  return 'source'
}

function resolveRename(path: string): string {
  if (path.includes('{')) {
    return path.replace(/\{[^}]*? => ([^}]*)\}/g, '$1').replace(/\/{2,}/g, '/')
  }
  const arrow = path.indexOf(' => ')
  return arrow === -1 ? path : path.slice(arrow + 4)
}

export function countNumstat(numstat: string, config: SizeConfig = DEFAULT_SIZE_CONFIG): SizeCount {
  const count: SizeCount = {
    source: { added: 0, deleted: 0 },
    test: { added: 0, deleted: 0 },
    docs: { added: 0, deleted: 0 },
    excluded: { added: 0, deleted: 0 },
    pureDeletion: false,
  }
  for (const line of numstat.split(/\r?\n/)) {
    const [added, deleted, ...rest] = line.split('\t')
    if (!rest.length || added === '-' || deleted === '-') continue
    const bucket = count[classifyPath(resolveRename(rest.join('\t')), config)]
    bucket.added += Number(added)
    bucket.deleted += Number(deleted)
  }
  count.pureDeletion = count.source.added === 0 && count.source.deleted > 0
  return count
}
