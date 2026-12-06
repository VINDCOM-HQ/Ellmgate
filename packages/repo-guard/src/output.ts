function terminated(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`
}

export function writeOut(text: string): void {
  process.stdout.write(terminated(text))
}

export function writeErr(text: string): void {
  process.stderr.write(terminated(text))
}

export function truncate(text: string, max = 120): string {
  const single = text.replace(/\s+/g, " ").trim()
  return single.length > max ? `${single.slice(0, max - 3)}...` : single
}
