import { microUtilsReplacements, nativeReplacements, preferredReplacements, resolveDocUrl } from 'module-replacements'

export interface Replacement {
  id: string
  type: string
  url: string | null
  description: string | null
  example: string | null
}

const MANIFESTS = [nativeReplacements, microUtilsReplacements, preferredReplacements]
const PLATFORM_TYPES = new Set(['native', 'simple'])

/** Every e18e replacement the native, micro-utility and preferred manifests map `name` to, native first. */
export function replacementsFor(name: string): Replacement[] {
  const found: Replacement[] = []
  for (const manifest of MANIFESTS) {
    if (!Object.hasOwn(manifest.mappings, name)) continue
    for (const id of manifest.mappings[name].replacements) {
      if (!Object.hasOwn(manifest.replacements, id)) continue
      const replacement = manifest.replacements[id]
      found.push({
        id,
        type: replacement.type,
        url: resolveDocUrl(replacement.url),
        description: 'description' in replacement ? (replacement.description ?? null) : null,
        example: 'example' in replacement ? (replacement.example ?? null) : null,
      })
    }
  }
  return found
}

export function platformCovered(names: string[]): string[] {
  return names.filter((name) => replacementsFor(name).some((r) => PLATFORM_TYPES.has(r.type)))
}
