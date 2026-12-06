import { describe, expect, it } from "bun:test"
import {
  agentsMdSubjectDigest,
  chooseEffectiveAgentsMd,
  toAgentsMdPayload,
  type AgentsMdCandidateTemplate,
  type AgentsMdCandidates,
} from "./resolve"

function template(id: string): AgentsMdCandidateTemplate {
  return { id, name: `Template ${id}`, content: `# ${id}\n`, contentSha256: id.repeat(64).slice(0, 64) }
}

const USER = template("u")
const ROLE_LOW = template("l")
const ROLE_HIGH = template("h")
const DEFAULT = template("d")

const ROLES = [
  { roleId: "role-high-number", priority: 5, template: ROLE_HIGH },
  { roleId: "role-low-number", priority: 1, template: ROLE_LOW },
]

const NONE: AgentsMdCandidates = { user: null, roles: [], fallback: null }

describe("chooseEffectiveAgentsMd precedence matrix", () => {
  const cases: Array<[string, AgentsMdCandidates, string[], string | null, string | null]> = [
    ["nothing configured", NONE, [], null, null],
    ["only a default", { ...NONE, fallback: DEFAULT }, [], "d", "default"],
    ["default and an unmatched role", { ...NONE, roles: ROLES, fallback: DEFAULT }, [], "d", "default"],
    [
      "one matched role beats the default",
      { ...NONE, roles: ROLES, fallback: DEFAULT },
      ["role-high-number"],
      "h",
      "role",
    ],
    [
      "the lowest priority number wins among matched roles",
      { ...NONE, roles: ROLES, fallback: DEFAULT },
      ["role-high-number", "role-low-number"],
      "l",
      "role",
    ],
    [
      "a direct user assignment beats roles and default",
      { user: USER, roles: ROLES, fallback: DEFAULT },
      ["role-low-number"],
      "u",
      "user",
    ],
    ["a direct user assignment with nothing else", { ...NONE, user: USER }, [], "u", "user"],
    ["matched roles with no assignment fall through to none", { ...NONE, roles: ROLES }, ["other"], null, null],
  ]

  it.each(cases)("%s", (_label, candidates, matchedRoleIds, expectedId, expectedSource) => {
    const effective = chooseEffectiveAgentsMd(candidates, matchedRoleIds)
    expect(effective?.templateId ?? null).toBe(expectedId)
    expect(effective?.source ?? null).toBe(expectedSource)
  })

  it("names the winning role", () => {
    expect(chooseEffectiveAgentsMd({ ...NONE, roles: ROLES }, ["role-low-number"])?.roleId).toBe("role-low-number")
  })

  it("does not mutate the candidate list", () => {
    const roles = [...ROLES]
    chooseEffectiveAgentsMd({ ...NONE, roles }, ["role-high-number", "role-low-number"])
    expect(roles).toEqual(ROLES)
  })
})

describe("payload and digest", () => {
  it("builds the version 1 payload with name, sha and content only", () => {
    const effective = chooseEffectiveAgentsMd({ ...NONE, fallback: DEFAULT }, [])
    expect(toAgentsMdPayload(effective)).toEqual({
      version: 1,
      name: "Template d",
      sha256: DEFAULT.contentSha256,
      content: "# d\n",
    })
    expect(toAgentsMdPayload(null)).toBeNull()
  })

  it("digests the sha, or none", () => {
    expect(agentsMdSubjectDigest(null)).toBe("agentsMd:none")
    expect(agentsMdSubjectDigest(chooseEffectiveAgentsMd({ ...NONE, user: USER }, []))).toBe(
      `agentsMd:${USER.contentSha256}`,
    )
  })
})
