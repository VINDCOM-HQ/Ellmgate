import { LanguagePolicy } from "../../packages/platform-core/src/schemas/language-policy"
import { admin, gateway, mockEntries, mockReset, POLICY_SETTLE_MS, record, sleep } from "./lib"
import { STYLE_REPLY } from "./style-reply"
import { completionsTurn, engineTurn, nativeTurn, newEngineSession, newGatewaySession, responsesTurn } from "./wire"

const POLICY = {
  enabled: true,
  language: "en-AU",
  spelling: "au",
  formality: "neutral",
  forbiddenCharacters: ["—", "–", "“", "”", "‘", "’", "…"],
  forbiddenPhrases: ["delve into"],
  styleGuide: "",
}

const FENCE = STYLE_REPLY.split("\n").slice(2, 5).join("\n")
const INLINE = STYLE_REPLY.match(/`[^`]+`/)?.[0] ?? ""

type Path = { label: string; run: () => Promise<{ status: number; text: string; done?: string }> }

function paths(): Path[] {
  return [
    {
      label: "/api/v1/chat native stream",
      run: async () => nativeTurn(await newGatewaySession(), [{ role: "user", content: "STYLE native" }]),
    },
    { label: "/v1/chat/completions stream", run: () => completionsTurn("STYLE completions stream", true) },
    { label: "/v1/chat/completions non-stream", run: () => completionsTurn("STYLE completions json", false) },
    { label: "/v1/responses stream", run: () => responsesTurn("STYLE responses stream", true) },
    { label: "/v1/responses non-stream", run: () => responsesTurn("STYLE responses json", false) },
    {
      label: "engine",
      run: async () => {
        const turn = await engineTurn(await newEngineSession(), "STYLE engine")
        return { status: turn.status, text: turn.text }
      },
    },
  ]
}

async function upstreamSystems(): Promise<string[][]> {
  return (await mockEntries())
    .filter((entry) => !entry.summary && entry.path.endsWith("/chat/completions"))
    .map((entry) => entry.system)
}

function sessionTitles(value: unknown): Map<string, string> {
  if (Array.isArray(value)) return new Map(value.flatMap((item) => [...sessionTitles(item)]))
  if (typeof value !== "object" || value === null) return new Map()
  const record = value as Record<string, unknown>
  if (typeof record.id === "string" && typeof record.title === "string") return new Map([[record.id, record.title]])
  return new Map(Object.values(record).flatMap((item) => [...sessionTitles(item)]))
}

async function titles(): Promise<Map<string, string>> {
  return sessionTitles((await gateway("GET", "/api/v1/sessions")).json)
}

function codeIntact(text: string): boolean {
  return text.includes(FENCE) && INLINE.length > 0 && text.includes(INLINE)
}

async function enabledChecks(): Promise<void> {
  const saved = await admin("PUT", "/api/v1/language-policy", POLICY)
  const stored = ((saved.json as { data?: LanguagePolicy.Managed } | null)?.data ??
    null) as LanguagePolicy.Managed | null
  record(
    "language policy saved through the console API",
    saved.status === 200 && stored !== null,
    `status=${saved.status}`,
  )
  if (!stored) return
  const managed = LanguagePolicy.Managed.parse({ ...stored, enabled: true })
  const block = LanguagePolicy.toSystemPromptBlock(managed)
  const expected = LanguagePolicy.cleanText(managed, STYLE_REPLY)
  process.stdout.write(`expected cleaned reply:\n${expected}\n`)
  await sleep(POLICY_SETTLE_MS)
  const before = await titles()
  for (const path of paths()) {
    await mockReset()
    const turn = await path.run()
    await sleep(1500)
    const systems = await upstreamSystems()
    const reached = systems.length > 0 && systems.every((system) => system.includes(block))
    record(
      `language block reaches the model on ${path.label}`,
      turn.status === 200 && reached,
      `status=${turn.status} upstream_calls=${systems.length} block_chars=${block.length}`,
    )
    const cleaned = turn.text === expected && (turn.done === undefined || turn.done === expected)
    record(
      `prose cleaned to the documented replacements on ${path.label}`,
      cleaned,
      `got=${JSON.stringify(turn.text).slice(0, 160)}${turn.done !== undefined ? ` done_matches=${turn.done === expected}` : ""}`,
    )
    record(
      `fenced and inline code byte-identical on ${path.label}`,
      codeIntact(turn.text),
      `fence=${turn.text.includes(FENCE)} inline=${turn.text.includes(INLINE)}`,
    )
  }
  const expectedTitle = LanguagePolicy.cleanText(managed, STYLE_REPLY.split("\n")[0] ?? "").trim()
  const generated = [...(await titles())]
    .filter(([id, title]) => !before.has(id) && title.startsWith("Prose:"))
    .map(([, title]) => title)
  record(
    "auto-generated session titles follow the language policy",
    generated.length > 0 && generated.every((title) => title === expectedTitle),
    `titles=${JSON.stringify(generated)} expected=${JSON.stringify(expectedTitle)}`,
  )
}

async function disabledChecks(): Promise<void> {
  const saved = await admin("PUT", "/api/v1/language-policy", { enabled: false })
  record("language policy disabled through the console API", saved.status === 200, `status=${saved.status}`)
  const marker =
    LanguagePolicy.toSystemPromptBlock(LanguagePolicy.Managed.parse({ ...POLICY, enabled: true })).split("\n")[0] ?? ""
  await sleep(POLICY_SETTLE_MS)
  for (const path of paths()) {
    await mockReset()
    const turn = await path.run()
    const systems = await upstreamSystems()
    const noBlock =
      systems.length > 0 && systems.every((system) => system.every((message) => !message.includes(marker)))
    record(
      `disabled policy adds no block on ${path.label}`,
      turn.status === 200 && noBlock,
      `status=${turn.status} upstream_calls=${systems.length}`,
    )
    record(
      `disabled policy leaves the reply unchanged on ${path.label}`,
      turn.text === STYLE_REPLY,
      `got=${JSON.stringify(turn.text).slice(0, 120)}`,
    )
  }
}

export async function languageChecks(): Promise<void> {
  await enabledChecks()
  await disabledChecks()
}
