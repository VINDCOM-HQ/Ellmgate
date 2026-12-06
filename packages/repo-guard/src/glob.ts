export type PathMatcher = (path: string) => boolean

function globsFor(pattern: string): readonly InstanceType<typeof Bun.Glob>[] {
  const direct = new Bun.Glob(pattern)
  return pattern.startsWith("**/") ? [direct, new Bun.Glob(pattern.slice(3))] : [direct]
}

export function compileGlobs(patterns: readonly string[]): PathMatcher {
  const globs = patterns.flatMap(globsFor)
  if (globs.length === 0) return () => false
  return (path) => globs.some((glob) => glob.match(path))
}

export function matchesGlob(pattern: string, path: string): boolean {
  return globsFor(pattern).some((glob) => glob.match(path))
}
