const NO_SESSION = "__workspace__"

export function joinScopeKey(dir: string, id: string | undefined) {
  return `${dir}\n${id ?? NO_SESSION}`
}

export function splitScopeKey(key: string) {
  const at = key.lastIndexOf("\n")
  if (at < 0) return { dir: key, id: undefined }
  const id = key.slice(at + 1)
  return { dir: key.slice(0, at), id: id === NO_SESSION ? undefined : id }
}
