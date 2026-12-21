import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import type { PersonaActivityView } from "#lib/personas/persona-activity-view.ts"

registerSvelteSsr()

const { default: PersonaUsageCard } = await import("./PersonaUsageCard.svelte")
const { default: TriggerResultsCard } = await import("./TriggerResultsCard.svelte")
const { default: PersonaActivityPanel } = await import("./PersonaActivityPanel.svelte")

const ZERO = {
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costMicroCents: 0,
  requestCount: 0,
}

const USAGE: PersonaActivityView.Usage = {
  range: { from: "2026-11-19", to: "2026-12-18" },
  total: { ...ZERO, inputTokens: 1200, outputTokens: 300, costMicroCents: 170_000_000, requestCount: 3 },
  unattributed: { ...ZERO, costMicroCents: 510_000_000, requestCount: 9 },
  period: { ...ZERO, costMicroCents: 680_000_000, requestCount: 14 },
  daily: [{ date: "2026-12-17", ...ZERO, inputTokens: 1200, outputTokens: 300, costMicroCents: 170_000_000, requestCount: 3 }],
  people: [{ label: "Ada Lovelace", costMicroCents: 170_000_000, requestCount: 3 }],
  peopleCount: 1,
}

const TRIGGERS: PersonaActivityView.Triggers = {
  configured: 2,
  fullDetail: false,
  results: [
    {
      id: "f1000000-0000-4000-8000-000000000001",
      at: "2026-12-18T10:00:00.000Z",
      outcome: "refused",
      subject: { event: "before_finish", action: "run_script", name: "lint" },
      code: "digest_mismatch",
      actor: "dev@example.test",
    },
  ],
}

describe("PersonaUsageCard", () => {
  it("shows cost, requests, tokens and people for the last 30 days with the top people", () => {
    const html = render(PersonaUsageCard, { props: { usage: USAGE, name: "reviewer" } }).body
    for (const text of ["Usage", "Last 30 days, 2026-11-19 to 2026-12-18", "$1.70", ">3<", "1.5K", "Ada Lovelace", "<caption"]) {
      expect(html).toContain(text)
    }
    expect(html).toContain("75% of all spend in this period carries no persona: usage recorded before clients reported one, or from a client that sends none.")
    expect(html).toContain("Counts usage that records the persona that answered: Desktop, TUI, VS Code, the console assistant and console chat.")
    expect(html).toContain(
      "Desktop, TUI and VS Code report the persona themselves and the gateway records the name as sent, so their attribution is client-reported, not verified.",
    )
  })

  it("says plainly when the persona has no recorded usage", () => {
    const html = render(PersonaUsageCard, { props: { usage: { ...USAGE, total: ZERO, daily: [], people: [], peopleCount: 0 }, name: "plan" } }).body
    expect(html).toContain("No usage recorded for <code>plan</code> in the last 30 days.")
    expect(html).not.toContain("<caption")
  })
})

describe("TriggerResultsCard", () => {
  it("lists each trigger result in plain words with its code, and links the audit log filter", () => {
    const html = render(TriggerResultsCard, { props: { triggers: TRIGGERS } }).body
    for (const text of [
      "Trigger results",
      "Before the agent says it is done: Run a check script",
      "<code class=\"text-xs text-[var(--muted-foreground)]\">lint</code>",
      "Refused",
      'data-tone="red"',
      "The script did not match its signed fingerprint",
      "digest_mismatch",
      "dev@example.test",
      'href="/audit-log?activity=harness_triggers"',
    ]) {
      expect(html).toContain(text)
    }
    expect(html).toContain("Without the Enterprise audit trail, devices report only refused triggers, without the reason code.")
  })

  it("explains an empty list and drops the edition note with full detail", () => {
    expect(render(TriggerResultsCard, { props: { triggers: { ...TRIGGERS, results: [] } } }).body).toContain("No trigger has run yet.")
    expect(render(TriggerResultsCard, { props: { triggers: { ...TRIGGERS, configured: 0, results: [] } } }).body).toContain(
      "This harness has no triggers.",
    )
    expect(render(TriggerResultsCard, { props: { triggers: { ...TRIGGERS, fullDetail: true } } }).body).not.toContain(
      "Without the Enterprise audit trail",
    )
  })
})

describe("PersonaActivityPanel", () => {
  it("shows only the parts the reader may see, and links the loop and lesson records", () => {
    const both = render(PersonaActivityPanel, { props: { name: "reviewer", usage: USAGE, triggers: TRIGGERS } }).body
    expect(both).toContain('data-testid="persona-usage"')
    expect(both).toContain('data-testid="trigger-results"')
    expect(both).toContain('href="/audit-log?activity=improvement_loop"')
    expect(both).toContain('href="/audit-log?activity=lessons"')
    const usageOnly = render(PersonaActivityPanel, { props: { name: "reviewer", usage: USAGE, triggers: null } }).body
    expect(usageOnly).toContain('data-testid="persona-usage"')
    expect(usageOnly).not.toContain('data-testid="trigger-results"')
  })
})
