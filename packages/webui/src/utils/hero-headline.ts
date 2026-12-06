import type { EnterpriseUser } from "@/context/enterprise-config"
import type { ChatAgentOption } from "@/types/agent-persona"

type LinePair = { withName: string[]; withoutName: string[] }

const HERO_BY_PERSONA: Record<string, LinePair> = {
  build: {
    withName: [
      "Hey {name}, what are we shipping today?",
      "{name}, got something you want to build? I’m all ears.",
      "{salute} {name} — what should we wire up first?",
      "{name}, throw me a feature or a bug and we’ll chase it.",
    ],
    withoutName: [
      "What are we shipping today?",
      "Got something you want to build? I’m all ears.",
      "{salute} — what should we wire up first?",
      "Throw me a feature or a bug and we’ll chase it.",
    ],
  },
  "code-review": {
    withName: [
      "Hey {name}, want a quick pass on some code?",
      "{name}, paste a diff or a file — I’ll nitpick nicely.",
      "Got a PR or snippet, {name}? Let’s review it.",
      "{name}, show me what you’re unsure about.",
    ],
    withoutName: [
      "Want a quick pass on some code?",
      "Paste a diff or a file — I’ll nitpick nicely.",
      "Got a PR or snippet? Let’s review it.",
      "Show me what you’re unsure about.",
    ],
  },
  documentation: {
    withName: [
      "Hey {name}, need something explained or written up?",
      "{name}, what should we document today?",
      "Docs time, {name} — where do you want to start?",
      "{name}, ask me anything and we’ll make it clear.",
    ],
    withoutName: [
      "Need something explained or written up?",
      "What should we document today?",
      "Docs time — where do you want to start?",
      "Ask me anything and we’ll make it clear.",
    ],
  },
  explore: {
    withName: [
      "Hey {name}, what do you feel like exploring?",
      "{name}, curious about something? Let’s wander.",
      "No agenda needed, {name} — what’s on your mind?",
      "{name}, ramble a bit and we’ll figure it out together.",
    ],
    withoutName: [
      "What do you feel like exploring?",
      "Curious about something? Let’s wander.",
      "No agenda needed — what’s on your mind?",
      "Ramble a bit and we’ll figure it out together.",
    ],
  },
  general: {
    withName: [
      "Hey {name}, what’s up?",
      "{name}, what can I help with today?",
      "Hi {name} — where should we start?",
      "{name}, ask me anything. Seriously.",
    ],
    withoutName: ["What’s up?", "What can I help with today?", "Where should we start?", "Ask me anything. Seriously."],
  },
  orchestrator: {
    withName: [
      "Hey {name}, got a multi-step thing to line up?",
      "{name}, what needs coordinating?",
      "Big picture time, {name} — what are we juggling?",
      "{name}, walk me through the moving parts.",
    ],
    withoutName: [
      "Got a multi-step thing to line up?",
      "What needs coordinating?",
      "Big picture time — what are we juggling?",
      "Walk me through the moving parts.",
    ],
  },
  plan: {
    withName: [
      "Hey {name}, what are we planning around?",
      "{name}, what’s the goal and what’s in the way?",
      "Let’s sketch a plan, {name} — what matters most?",
      "{name}, constraints first or dream scenario first?",
    ],
    withoutName: [
      "What are we planning around?",
      "What’s the goal and what’s in the way?",
      "Let’s sketch a plan — what matters most?",
      "Constraints first or dream scenario first?",
    ],
  },
  "security-review": {
    withName: [
      "Hey {name}, want a security lens on something?",
      "{name}, show me code, config, or a flow you’re worried about.",
      "Trust-but-verify time, {name} — what should we look at?",
      "{name}, red team vibes: what’s the attack surface?",
    ],
    withoutName: [
      "Want a security lens on something?",
      "Show me code, config, or a flow you’re worried about.",
      "Trust-but-verify time — what should we look at?",
      "Red team vibes: what’s the attack surface?",
    ],
  },
  "test-writer": {
    withName: [
      "Hey {name}, want tests around something specific?",
      "{name}, describe behavior or drop some code — I’ll help you test it.",
      "Let’s lock this down with tests, {name}. What’s the story?",
      "{name}, what should we prove with assertions?",
    ],
    withoutName: [
      "Want tests around something specific?",
      "Describe behavior or drop some code — I’ll help you test it.",
      "Let’s lock this down with tests. What’s the story?",
      "What should we prove with assertions?",
    ],
  },
}

const GENERIC: LinePair = {
  withName: [
    "Hey {name}, what should we dig into?",
    "{name}, I’m here — what’s first?",
    "Hi {name}, what sounds useful right now?",
    "{name}, casual mode: what do you need?",
  ],
  withoutName: [
    "What should we dig into?",
    "I’m here — what’s first?",
    "What sounds useful right now?",
    "Casual mode: what do you need?",
  ],
}

function normalizePersonaKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-")
}

function stableIndex(seed: string, modulo: number): number {
  if (modulo <= 0) return 0
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h) % modulo
}

export function firstNameFromEnterpriseUser(user: EnterpriseUser | undefined): string | undefined {
  if (!user) return undefined
  const dn = user.displayName?.trim()
  if (dn) {
    const first = dn.split(/\s+/)[0]
    if (first) return sanitizeFirstName(first)
  }
  const local = user.email?.split("@")[0]?.trim()
  if (!local) return undefined
  const part = local.split(/[._-]/)[0]
  return part ? sanitizeFirstName(part) : sanitizeFirstName(local)
}

function sanitizeFirstName(s: string): string {
  const t = s.trim()
  if (t.length <= 32) return t
  return `${t.slice(0, 32)}…`
}

export function salutationWordForLocalTime(at: Date = new Date()): string {
  const h = at.getHours()
  if (h >= 5 && h < 12) return "Morning"
  if (h >= 12 && h < 17) return "Afternoon"
  if (h >= 17 && h < 22) return "Evening"
  return "Night"
}

function applyHeroLinePlaceholders(line: string, firstName: string | undefined, at: Date): string {
  let s = line.replace(/\{salute\}/g, salutationWordForLocalTime(at))
  if (firstName) s = s.replace(/\{name\}/g, firstName)
  return s
}

function pickLine(pair: LinePair, firstName: string | undefined, seed: string, varietySalt: number, at: Date): string {
  const useName = !!firstName
  const list = useName ? pair.withName : pair.withoutName
  const i = stableIndex(`${seed}|v:${varietySalt}`, list.length)
  const line = list[i]!
  return applyHeroLinePlaceholders(line, firstName, at)
}

export function heroHeadlineForChat(opts: {
  firstName: string | undefined
  agentName: string | null
  agents: ChatAgentOption[] | undefined
  varietySalt?: number
  at?: Date
}): string {
  const { firstName, agentName, agents, varietySalt = 0, at = new Date() } = opts

  if (!agentName || !agents?.length) {
    const seed = `generic|${firstName ?? ""}`
    return pickLine(GENERIC, firstName, seed, varietySalt, at)
  }

  const agent = agents.find((a) => a.name === agentName)
  if (!agent) {
    return pickLine(GENERIC, firstName, `missing|${agentName}|${firstName ?? ""}`, varietySalt, at)
  }

  const key = normalizePersonaKey(agent.name)
  const pool = HERO_BY_PERSONA[key]
  if (pool) {
    const seed = `${key}|${firstName ?? ""}|${agent.name}`
    return pickLine(pool, firstName, seed, varietySalt, at)
  }

  const label = agent.name.trim()
  const seed = `custom|${label}|${firstName ?? ""}`
  const desc = agent.description?.trim()
  if (desc) {
    const short = desc.length > 88 ? `${desc.slice(0, 87).trimEnd()}…` : desc
    const variantsWithName = [
      (fn: string, d: string) => `Hey ${fn} — I’m your ${d}. What do you want to explore?`,
      (fn: string, d: string) => `${fn}, think of me as your ${d}. Want to dive in?`,
      (fn: string, d: string) => `Hi ${fn} — ${d} at your service. What’s the goal?`,
    ]
    const variantsNoName = [
      (d: string) => `I’m your ${d} — what do you want to explore?`,
      (d: string) => `Think of me as your ${d}. Want to dive in?`,
      (d: string) => `${d} at your service. What’s the goal?`,
    ]
    if (firstName) {
      const vi = stableIndex(`${seed}|desc|v:${varietySalt}`, variantsWithName.length)
      return variantsWithName[vi]!(firstName, short)
    }
    const vi = stableIndex(`${seed}|desc|v:${varietySalt}`, variantsNoName.length)
    return variantsNoName[vi]!(short)
  }
  if (firstName) {
    const lines = [
      `Hey ${firstName}, I’m on the “${label}” vibe today — what’s up?`,
      `${firstName}, let’s roll as ${label} — what do you need?`,
      `Hi ${firstName} — ${label} here. What should we tackle?`,
      `Hey ${firstName}, ${label} mode: where do we start?`,
    ]
    return lines[stableIndex(`${seed}|v:${varietySalt}`, lines.length)]!
  }
  const lines = [
    `I’m on the “${label}” vibe — what’s up?`,
    `Let’s roll as ${label} — what do you need?`,
    `${label} mode: where do we start?`,
    `What should we tackle with ${label}?`,
  ]
  return lines[stableIndex(`${seed}|v:${varietySalt}`, lines.length)]!
}
