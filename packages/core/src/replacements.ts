import { type ManifestModule, microUtilsReplacements, nativeReplacements, preferredReplacements, resolveDocUrl } from 'module-replacements'

export interface Replacement {
  id: string
  type: string
  url: string | null
  description: string | null
  example: string | null
}

const PLATFORM_MANIFESTS = [nativeReplacements, microUtilsReplacements]
const MANIFESTS = [...PLATFORM_MANIFESTS, preferredReplacements]
const PLATFORM_TYPES = new Set(['native', 'simple'])

/** Every e18e replacement the native, micro-utility and preferred manifests map `name` to, native first. */
export function replacementsFor(name: string): Replacement[] {
  return lookup(MANIFESTS, name)
}

function lookup(manifests: ManifestModule[], name: string): Replacement[] {
  const found: Replacement[] = []
  for (const manifest of manifests) {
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
  return names.filter((name) => lookup(PLATFORM_MANIFESTS, name).some((r) => PLATFORM_TYPES.has(r.type)))
}
