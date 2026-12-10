import { describe, expect, it } from "bun:test"
import {
  documentationAddressIssue,
  documentationExcerpt,
  documentationNameIssue,
  documentationUrlIssue,
  findPinnedDocumentation,
  normalizeDocumentationUrl,
  pinnedPromptLines,
  type PinnedDocumentationSource,
} from "#lib/server/assistant-doc-sources.ts"

const saved: PinnedDocumentationSource = {
  id: "44440000-0000-4000-8000-000000000004",
  name: "Runbook",
  url: "https://handbook.example.com/runbook",
  kind: "page",
}

describe("documentation sources", () => {
  it("accepts a public https page and normalises it", () => {
    expect(documentationUrlIssue("https://handbook.example.com/runbook/")).toBeNull()
    expect(documentationNameIssue("  Platform runbook  ")).toBeNull()
    expect(normalizeDocumentationUrl("https://Handbook.example.com/runbook/#start")).toBe(
      "https://handbook.example.com/runbook",
    )
  })

  it("rejects addresses the assistant must not fetch", () => {
    expect(documentationUrlIssue("http://handbook.example.com/runbook")).toBe("Enter an https URL.")
    expect(documentationUrlIssue("https://docs.ellmgate.ai/deploy/docker-compose/")).toBe(
      "The official Ellmgate docs are already included.",
    )
    const withUserinfo = new URL("https://handbook.example.com/runbook")
    withUserinfo.username = "viewer"
    expect(documentationUrlIssue(withUserinfo.href)).toBe("That address is not allowed.")
    expect(documentationUrlIssue("https://localhost/runbook")).toBe("That address is not allowed.")
    expect(documentationUrlIssue("https://10.1.1.1/runbook")).toBe("That address is not allowed.")
    expect(documentationUrlIssue("https://metadata.google.internal/")).toBe("That address is not allowed.")
    expect(documentationUrlIssue("javascript:alert(1)")).toBe("Enter an https URL.")
    expect(documentationNameIssue("")).toBe("Enter a name.")
  })

  it("rejects private resolved addresses", () => {
    expect(documentationAddressIssue(["93.184.216.34"])).toBeNull()
    expect(documentationAddressIssue(["10.0.0.4"])).toBe("That address is not allowed.")
    expect(documentationAddressIssue(["127.0.0.1"])).toBe("That address is not allowed.")
    expect(documentationAddressIssue([])).toBe("That address could not be checked.")
  })

  it("reads only a saved page and strips its markup", () => {
    expect(findPinnedDocumentation("https://handbook.example.com/runbook/", [saved])?.id).toBe(saved.id)
    expect(findPinnedDocumentation("https://other.example.com/runbook", [saved])).toBeUndefined()
    expect(findPinnedDocumentation("https://docs.ellmgate.ai/deploy/docker-compose/", [saved])).toBeUndefined()
    expect(documentationExcerpt("<style>x{}</style><p>Hello <mark>there</mark></p>")).toBe("Hello there")
  })

  it("lists pinned pages for the assistant prompt", () => {
    expect(pinnedPromptLines([])).toEqual([])
    expect(pinnedPromptLines([{ name: "Runbook", url: saved.url }])[1]).toBe(`- Runbook: ${saved.url}`)
  })
})
