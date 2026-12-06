export type SkillSelection = {
  skillNames: string[]
  text: string
}

const SKILL_TOKEN = /^\/([a-zA-Z0-9_-]+)/

export function extractSkillSelections(input: string, knownSkillNames: readonly string[]): SkillSelection {
  const canonicalByLower = new Map(knownSkillNames.map((n) => [n.toLowerCase(), n]))
  const skillNames: string[] = []
  const seen = new Set<string>()

  const pushSkill = (canonical: string) => {
    const key = canonical.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    skillNames.push(canonical)
  }

  const lines = input.split("\n")
  let i = 0
  for (; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    const m = /^\/([a-zA-Z0-9_-]+)$/.exec(trimmed)
    if (!m) break
    const canonical = canonicalByLower.get(m[1]!.toLowerCase())
    if (!canonical) break
    pushSkill(canonical)
  }

  let rest = lines.slice(i).join("\n")

  const leading = rest.replace(/^\s+/, "")
  const inline = SKILL_TOKEN.exec(leading)
  if (inline) {
    const canonical = canonicalByLower.get(inline[1]!.toLowerCase())
    const after = leading.slice(inline[0].length)
    if (canonical && /^\s/.test(after)) {
      pushSkill(canonical)
      rest = after.replace(/^\s+/, "")
    }
  }

  return { skillNames, text: rest.trim() }
}
