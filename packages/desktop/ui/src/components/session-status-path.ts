export const homeRelative = (directory: string | undefined, home: string | undefined): string => {
  const dir = directory ?? ""
  if (!home || !dir.startsWith(home)) return dir
  return `~${dir.slice(home.length)}`
}
