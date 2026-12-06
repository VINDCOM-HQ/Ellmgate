const ELLIPSIS = "…"

function pathParts(path: string): string[] {
  return path.replace(/[/\\]+$/, "").split(/[/\\]/)
}

export function fileNameOf(path: string | undefined): string {
  return path ? (pathParts(path).pop() ?? "") : ""
}

export function parentDirOf(path: string | undefined): string {
  return path ? `${pathParts(path).slice(0, -1).join("/")}/` : ""
}

function suffixOf(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot < 1 ? "" : name.slice(dot)
}

export function clipFileName(path: string | undefined, limit = 20): string {
  const name = fileNameOf(path)
  if (name.length <= limit) return name
  const suffix = suffixOf(name)
  const stemRoom = limit - suffix.length - 1
  return stemRoom > 0 ? name.slice(0, stemRoom) + ELLIPSIS + suffix : name.slice(0, limit - 1) + ELLIPSIS
}
