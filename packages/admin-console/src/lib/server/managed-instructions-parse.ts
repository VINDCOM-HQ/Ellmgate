export const MAX_INSTRUCTION_BYTES = 256 * 1024

export function parseInstructionEntries(entries: unknown): string[] {
  if (!Array.isArray(entries)) return []

  const out: string[] = []
  for (const entry of entries) {
    if (typeof entry === "string") {
      const trimmed = entry.trim()
      if (trimmed.length > 0) out.push(trimmed)
      continue
    }
    if (entry && typeof entry === "object" && "content" in entry) {
      const content = (entry as { content?: unknown }).content
      if (typeof content === "string") {
        const trimmed = content.trim()
        if (trimmed.length > 0) out.push(trimmed)
      }
    }
  }
  return out
}

export function capInstructionBytes(instructions: string[]): { instructions: string[]; totalBytes: number } {
  let total = 0
  const capped: string[] = []
  for (const instruction of instructions) {
    const bytes = Buffer.byteLength(instruction, "utf8")
    if (total + bytes > MAX_INSTRUCTION_BYTES) break
    capped.push(instruction)
    total += bytes
  }
  return { instructions: capped, totalBytes: total }
}
