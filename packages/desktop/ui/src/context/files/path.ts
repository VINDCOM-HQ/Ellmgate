const FILE_SCHEME = "file://"

const GIT_ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  r: "\r",
  t: "\t",
  b: "\b",
  f: "\f",
  v: "\v",
}

const OCTAL_RUN = /^[0-7]{1,3}/

export function stripFileProtocol(input: string) {
  return input.startsWith(FILE_SCHEME) ? input.slice(FILE_SCHEME.length) : input
}

export function stripQueryAndHash(input: string) {
  const cut = [input.indexOf("#"), input.indexOf("?")].filter((index) => index >= 0)
  return cut.length === 0 ? input : input.slice(0, Math.min(...cut))
}

function readEscape(body: string, at: number): { bytes: number[]; consumed: number } {
  const marker = body[at + 1]
  if (marker === undefined) return { bytes: [0x5c], consumed: 1 }
  const octal = body.slice(at + 1).match(OCTAL_RUN)
  if (octal) return { bytes: [parseInt(octal[0], 8)], consumed: 1 + octal[0].length }
  const literal = GIT_ESCAPES[marker] ?? marker
  return { bytes: [literal.charCodeAt(0)], consumed: 2 }
}

export function unquoteGitPath(input: string) {
  const quoted = input.startsWith('"') && input.endsWith('"')
  if (!quoted) return input
  const body = input.slice(1, -1)
  const bytes: number[] = []
  let cursor = 0
  while (cursor < body.length) {
    if (body[cursor] !== "\\") {
      bytes.push(body.charCodeAt(cursor))
      cursor += 1
      continue
    }
    const escape = readEscape(body, cursor)
    bytes.push(...escape.bytes)
    cursor += escape.consumed
  }
  return new TextDecoder().decode(Uint8Array.from(bytes))
}

export function decodeFilePath(input: string) {
  try {
    return decodeURIComponent(input)
  } catch {
    return input
  }
}

export function encodeFilePath(filepath: string): string {
  return filepath.split("/").map(encodeURIComponent).join("/")
}

function dropPrefix(value: string, prefix: string) {
  return prefix && value.startsWith(prefix) ? value.slice(prefix.length) : value
}

export function relativeToRoot(input: string, root: string) {
  const withSlash = root.endsWith("/") ? root : `${root}/`
  const cleaned = unquoteGitPath(decodeFilePath(stripQueryAndHash(stripFileProtocol(input))))
  return [withSlash, root, "./", "/"].reduce(dropPrefix, cleaned)
}

export function createPathHelpers(scope: () => string) {
  const normalize = (input: string) => relativeToRoot(input, scope())
  return {
    normalize,
    tab: (input: string) => `${FILE_SCHEME}${encodeFilePath(normalize(input))}`,
    pathFromTab: (value: string) => (value.startsWith(FILE_SCHEME) ? normalize(value) : undefined),
    normalizeDir: (input: string) => normalize(input).replace(/\/+$/, ""),
  }
}
