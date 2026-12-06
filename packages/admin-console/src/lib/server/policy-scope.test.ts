import { describe, expect, it, mock } from "bun:test"

mock.module("#db", () => ({
  db: () => {
    throw new Error("no database in this test")
  },
}))

const { callerToolRules, applicablePolicies, isGlobalPolicy, policyScopeFor } = await import("./policy-scope")
const { policyRules } = await import("./agent-config/managed-config-mapping")
const { orderedGatewayRules } = await import("./gateway-agent-tools/caller-policy")
const { isGatewayToolAllowedByPolicy, policyActionForCall } = await import("./gateway-agent-tools/permissions")

const ENGINEERING = "c1000000-0000-4000-8000-000000000001"
const FINANCE = "c2000000-0000-4000-8000-000000000002"
const ALICE = "d1000000-0000-4000-8000-000000000001"
const BOB = "d2000000-0000-4000-8000-000000000002"

type PolicyRow = {
  enabled: boolean
  roleIds: string[]
  userIds: string[]
  priority: number
  rules: Record<string, unknown>[]
}
type ToolRow = { roleId: string; toolId: string; pattern: string | null; action: string; priority: number }

const policy = (roleIds: string[], priority: number, tool: string, action: string, enabled = true): PolicyRow => ({
  enabled,
  roleIds,
  userIds: [],
  priority,
  rules: [{ permission: tool, pattern: "*", action }],
})

const userPolicy = (userIds: string[], priority: number, tool: string, action: string, roleIds: string[] = []) => ({
  ...policy(roleIds, priority, tool, action),
  userIds,
})

const toolRow = (roleId: string, tool: string, action: string): ToolRow => ({
  roleId,
  toolId: tool,
  pattern: null,
  action,
  priority: 0,
})

function globMatches(value: string, glob: string): boolean {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
  return new RegExp(`^${escaped}$`).test(value)
}

function engineAction(tool: string, rules: readonly { permission: string; pattern: string; action: string }[]) {
  const governing = rules.filter((rule) => rule.pattern === "*" && globMatches(tool, rule.permission)).at(-1)
  return governing?.action ?? "allow"
}

type EngineRule = { permission: string; pattern: string; action: string }

function engineDecision(tool: string, command: string, rules: readonly EngineRule[]): string {
  const governing = rules
    .filter((rule) => globMatches(tool, rule.permission) && globMatches(command, rule.pattern))
    .at(-1)
  return governing?.action ?? "ask"
}

const patternPolicy = (priority: number, rules: EngineRule[], roleIds: string[] = []): PolicyRow => ({
  enabled: true,
  roleIds,
  userIds: [],
  priority,
  rules,
})

type Caller = { roleIds: string[]; userId: string | null }

function builderAction(tool: string, rows: ToolRow[], policies: PolicyRow[], caller: Caller): string {
  return engineAction(tool, policyRules(callerToolRules(rows, policies, caller)))
}

function gatewayAction(tool: string, rows: ToolRow[], policies: PolicyRow[], caller: Caller, target = "x"): string {
  return policyActionForCall(tool, target, orderedGatewayRules(rows, policies, caller))
}

type Case = {
  readonly name: string
  readonly rows: ToolRow[]
  readonly policies: PolicyRow[]
  readonly roles: string[]
  readonly user?: string
  readonly tool: string
  readonly expected: string
}

const CASES: readonly Case[] = [
  {
    name: "a global policy applies to every user",
    rows: [],
    policies: [policy([], 0, "webfetch", "deny")],
    roles: [],
    tool: "webfetch",
    expected: "deny",
  },
  {
    name: "a role policy applies to members of the role",
    rows: [],
    policies: [policy([ENGINEERING], 0, "webfetch", "ask_allow_session")],
    roles: [ENGINEERING],
    tool: "webfetch",
    expected: "ask_allow_session",
  },
  {
    name: "a role policy never applies to non-members",
    rows: [],
    policies: [policy([FINANCE], 0, "webfetch", "deny")],
    roles: [ENGINEERING],
    tool: "webfetch",
    expected: "allow",
  },
  {
    name: "a role policy overrides a global policy at the same priority",
    rows: [],
    policies: [policy([ENGINEERING], 0, "bash", "allow"), policy([], 0, "bash", "ask")],
    roles: [ENGINEERING],
    tool: "bash",
    expected: "allow",
  },
  {
    name: "a higher-priority global policy overrides a lower-priority role policy",
    rows: [],
    policies: [policy([ENGINEERING], 0, "bash", "allow"), policy([], 10, "bash", "deny")],
    roles: [ENGINEERING],
    tool: "bash",
    expected: "deny",
  },
  {
    name: "a user policy applies to the listed user",
    rows: [],
    policies: [userPolicy([ALICE], 0, "webfetch", "deny")],
    roles: [],
    user: ALICE,
    tool: "webfetch",
    expected: "deny",
  },
  {
    name: "a user policy never applies to another user",
    rows: [],
    policies: [userPolicy([ALICE], 0, "webfetch", "deny")],
    roles: [ENGINEERING],
    user: BOB,
    tool: "webfetch",
    expected: "allow",
  },
  {
    name: "a user policy never applies to a caller with no known user",
    rows: [],
    policies: [userPolicy([ALICE], 0, "webfetch", "deny")],
    roles: [ENGINEERING],
    tool: "webfetch",
    expected: "allow",
  },
  {
    name: "a policy with roles and users applies to a holder of a listed role",
    rows: [],
    policies: [userPolicy([ALICE], 0, "bash", "deny", [ENGINEERING])],
    roles: [ENGINEERING],
    user: BOB,
    tool: "bash",
    expected: "deny",
  },
  {
    name: "a policy with roles and users applies to a listed user without the role",
    rows: [],
    policies: [userPolicy([ALICE], 0, "bash", "deny", [FINANCE])],
    roles: [ENGINEERING],
    user: ALICE,
    tool: "bash",
    expected: "deny",
  },
  {
    name: "a user policy overrides role and global policies at the same priority",
    rows: [],
    policies: [
      userPolicy([ALICE], 0, "edit", "allow"),
      policy([ENGINEERING], 0, "edit", "deny"),
      policy([], 0, "edit", "ask"),
    ],
    roles: [ENGINEERING],
    user: ALICE,
    tool: "edit",
    expected: "allow",
  },
  {
    name: "a user without the user policy keeps the role policy",
    rows: [],
    policies: [userPolicy([ALICE], 0, "edit", "allow"), policy([ENGINEERING], 0, "edit", "deny")],
    roles: [ENGINEERING],
    user: BOB,
    tool: "edit",
    expected: "deny",
  },
  {
    name: "a higher-priority role policy overrides a lower-priority user policy",
    rows: [],
    policies: [userPolicy([ALICE], 0, "edit", "allow"), policy([ENGINEERING], 5, "edit", "deny")],
    roles: [ENGINEERING],
    user: ALICE,
    tool: "edit",
    expected: "deny",
  },
  {
    name: "a disabled user policy is ignored",
    rows: [],
    policies: [{ ...userPolicy([ALICE], 0, "webfetch", "deny"), enabled: false }],
    roles: [],
    user: ALICE,
    tool: "webfetch",
    expected: "allow",
  },
  {
    name: "a disabled policy is ignored",
    rows: [],
    policies: [policy([], 0, "webfetch", "deny", false)],
    roles: [],
    tool: "webfetch",
    expected: "allow",
  },
  {
    name: "a tool permission row for another role is ignored",
    rows: [toolRow(FINANCE, "websearch", "deny")],
    policies: [],
    roles: [ENGINEERING],
    tool: "websearch",
    expected: "allow",
  },
  {
    name: "a tool permission row applies to its own role",
    rows: [toolRow(ENGINEERING, "websearch", "deny")],
    policies: [],
    roles: [ENGINEERING],
    tool: "websearch",
    expected: "deny",
  },
  {
    name: "a policy overrides a tool permission row",
    rows: [toolRow(ENGINEERING, "websearch", "deny")],
    policies: [policy([], 0, "websearch", "allow")],
    roles: [ENGINEERING],
    tool: "websearch",
    expected: "allow",
  },
  ...tiedPolicyCases(),
]

function tiedPolicyCases(): Case[] {
  const pairs: readonly (readonly [string, string, string])[] = [
    ["deny", "ask", "deny"],
    ["deny", "allow", "deny"],
    ["ask", "allow", "ask"],
    ["deny", "ask_allow_session", "deny"],
    ["ask", "ask_allow_session", "ask"],
    ["ask_allow_session", "allow", "ask_allow_session"],
  ]
  return pairs.flatMap(([stricter, looser, expected]) => [
    {
      name: `equal-priority global policies resolve ${stricter} over ${looser} when ${stricter} is stored first`,
      rows: [],
      policies: [policy([], 3, "bash", stricter), policy([], 3, "bash", looser)],
      roles: [],
      tool: "bash",
      expected,
    },
    {
      name: `equal-priority role policies resolve ${stricter} over ${looser} when ${looser} is stored first`,
      rows: [],
      policies: [policy([ENGINEERING], 3, "bash", looser), policy([FINANCE], 3, "bash", stricter)],
      roles: [ENGINEERING, FINANCE],
      tool: "bash",
      expected,
    },
    {
      name: `equal-priority user policies resolve ${stricter} over ${looser} whatever the stored order`,
      rows: [],
      policies: [userPolicy([ALICE], 3, "bash", stricter), userPolicy([ALICE], 3, "bash", looser)],
      roles: [],
      user: ALICE,
      tool: "bash",
      expected,
    },
    {
      name: `equal-priority tool permission rows resolve ${stricter} over ${looser}`,
      rows: [toolRow(ENGINEERING, "bash", looser), toolRow(FINANCE, "bash", stricter)],
      policies: [],
      roles: [ENGINEERING, FINANCE],
      tool: "bash",
      expected,
    },
  ])
}

const callerOf = (testCase: Case): Caller => ({ roleIds: testCase.roles, userId: testCase.user ?? null })

describe("effective tool policy for a caller", () => {
  for (const testCase of CASES) {
    it(`console config builder: ${testCase.name}`, () => {
      expect(builderAction(testCase.tool, testCase.rows, testCase.policies, callerOf(testCase))).toBe(testCase.expected)
    })
    it(`gateway: ${testCase.name}`, () => {
      expect(gatewayAction(testCase.tool, testCase.rows, testCase.policies, callerOf(testCase))).toBe(testCase.expected)
    })
  }

  it("orders applicable policies by priority, then global, role and user scope, then stored order", () => {
    const ordered = applicablePolicies(
      [
        { ...userPolicy([ALICE], 1, "a", "allow"), name: "user-1" },
        { ...policy([ENGINEERING], 1, "a", "allow"), name: "role-1" },
        { ...policy([], 1, "a", "allow"), name: "global-1" },
        { ...userPolicy([ALICE], 0, "a", "allow"), name: "user-0" },
        { ...policy([ENGINEERING], 0, "a", "allow"), name: "role-0" },
        { ...policy([], 0, "a", "allow"), name: "global-0" },
        { ...policy([FINANCE], 0, "a", "allow"), name: "other-role" },
        { ...userPolicy([BOB], 0, "a", "allow"), name: "other-user" },
      ],
      { roleIds: [ENGINEERING], userId: ALICE },
    )
    expect(ordered.map((entry) => entry.name)).toEqual(["global-0", "role-0", "user-0", "global-1", "role-1", "user-1"])
  })

  it("resolves the same tool and pattern across equal-priority policies to the strictest action in the signed rules", () => {
    const rules = policyRules(
      callerToolRules(
        [],
        [
          {
            enabled: true,
            roleIds: [],
            userIds: [],
            priority: 4,
            rules: [
              { permission: "bash", pattern: "*", action: "deny" },
              { permission: "bash", pattern: "git status", action: "allow" },
            ],
          },
          {
            enabled: true,
            roleIds: [],
            userIds: [],
            priority: 4,
            rules: [{ permission: "bash", pattern: "git status", action: "ask" }],
          },
        ],
        { roleIds: [], userId: null },
      ),
    )
    const gitStatus = rules.filter((rule) => rule.permission === "bash" && rule.pattern === "git status")
    expect(gitStatus.map((rule) => rule.action)).toEqual(["ask", "ask"])
    expect(rules.find((rule) => rule.pattern === "*")?.action).toBe("deny")
  })

  it("keeps an exception inside one policy when no tied policy names the same tool and pattern", () => {
    const rules = policyRules(
      callerToolRules(
        [],
        [
          {
            enabled: true,
            roleIds: [],
            userIds: [],
            priority: 4,
            rules: [
              { permission: "bash", pattern: "*", action: "deny" },
              { permission: "bash", pattern: "git status", action: "allow" },
            ],
          },
          {
            enabled: true,
            roleIds: [],
            userIds: [],
            priority: 4,
            rules: [{ permission: "read", pattern: "*", action: "allow" }],
          },
        ],
        { roleIds: [], userId: null },
      ),
    )
    expect(rules.find((rule) => rule.permission === "bash" && rule.pattern === "git status")?.action).toBe("allow")
  })

  it("lets a later priority loosen a tool that an earlier tie resolved to deny", () => {
    const policies = [policy([], 1, "bash", "allow"), policy([], 1, "bash", "deny"), policy([], 2, "bash", "allow")]
    expect(builderAction("bash", [], policies, { roleIds: [], userId: null })).toBe("allow")
    expect(gatewayAction("bash", [], policies, { roleIds: [], userId: null })).toBe("allow")
  })

  describe("tied policies with overlapping patterns", () => {
    const nobody: Caller = { roleIds: [], userId: null }
    const ownerExample = [
      patternPolicy(0, [
        { permission: "bash", pattern: "rm *", action: "deny" },
        { permission: "bash", pattern: "*", action: "allow" },
      ]),
      patternPolicy(0, [{ permission: "bash", pattern: "curl *", action: "ask" }]),
    ]
    const engineRules = (policies: PolicyRow[], caller: Caller = nobody): EngineRule[] =>
      policyRules(callerToolRules([], policies, caller))

    it("console config builder and engine: inside one policy the most specific rule wins whatever its saved order", () => {
      for (const rules of [
        [
          { permission: "bash", pattern: "rm *", action: "deny" },
          { permission: "bash", pattern: "*", action: "allow" },
        ],
        [
          { permission: "bash", pattern: "*", action: "allow" },
          { permission: "bash", pattern: "rm *", action: "deny" },
        ],
      ]) {
        const delivered = engineRules([patternPolicy(0, rules)])
        expect(engineDecision("bash", "rm x", delivered)).toBe("deny")
        expect(engineDecision("bash", "ls", delivered)).toBe("allow")
      }
      const allowlist = engineRules([
        patternPolicy(0, [
          { permission: "bash", pattern: "git status", action: "allow" },
          { permission: "bash", pattern: "*", action: "deny" },
        ]),
      ])
      expect(engineDecision("bash", "git status", allowlist)).toBe("allow")
      expect(engineDecision("bash", "rm x", allowlist)).toBe("deny")
    })

    it("console config builder and engine: an exact tie of specificity inside one policy goes to the stricter action", () => {
      const delivered = engineRules([
        patternPolicy(0, [
          { permission: "bash", pattern: "a*", action: "deny" },
          { permission: "bash", pattern: "*a", action: "allow" },
        ]),
      ])
      expect(engineDecision("bash", "aa", delivered)).toBe("deny")
    })

    it("console config builder and engine: a later priority still decides over a more specific rule of an earlier one", () => {
      const delivered = engineRules([
        patternPolicy(0, [{ permission: "bash", pattern: "rm *", action: "deny" }]),
        patternPolicy(10, [{ permission: "bash", pattern: "*", action: "allow" }]),
      ])
      expect(engineDecision("bash", "rm x", delivered)).toBe("allow")
    })

    it("console config builder and engine: a looser tied rule never outranks a stricter overlapping one", () => {
      const rules = engineRules(ownerExample)
      expect(engineDecision("bash", "curl x", rules)).toBe("ask")
      expect(engineDecision("bash", "ls", rules)).toBe("allow")
    })

    it("console config builder and engine: the stored order of the tied policies does not change the outcome", () => {
      const rules = engineRules([...ownerExample].reverse())
      expect(engineDecision("bash", "curl x", rules)).toBe("ask")
      expect(engineDecision("bash", "ls", rules)).toBe("allow")
    })

    it("console config builder and engine: each tied policy keeps its own last match wins order", () => {
      const policies = [
        patternPolicy(0, [
          { permission: "bash", pattern: "*", action: "allow" },
          { permission: "bash", pattern: "rm *", action: "deny" },
        ]),
        patternPolicy(0, [{ permission: "bash", pattern: "curl *", action: "ask" }]),
      ]
      for (const ordered of [policies, [...policies].reverse()]) {
        const rules = engineRules(ordered)
        expect(engineDecision("bash", "rm x", rules)).toBe("deny")
        expect(engineDecision("bash", "curl x", rules)).toBe("ask")
        expect(engineDecision("bash", "ls", rules)).toBe("allow")
      }
    })

    it("console config builder and engine: a tied allow-all policy keeps another policy's exceptions", () => {
      const policies = [
        patternPolicy(0, [{ permission: "*", pattern: "*", action: "allow" }]),
        patternPolicy(0, [
          { permission: "bash", pattern: "*", action: "deny" },
          { permission: "bash", pattern: "git status", action: "allow" },
        ]),
      ]
      for (const ordered of [policies, [...policies].reverse()]) {
        const rules = engineRules(ordered)
        expect(engineDecision("bash", "git status", rules)).toBe("allow")
        expect(engineDecision("bash", "ls", rules)).toBe("deny")
        expect(engineDecision("read", "a.txt", rules)).toBe("allow")
      }
    })

    it("console config builder and engine: a tied destructive-command deny keeps another policy's allowed commands", () => {
      const policies = [
        patternPolicy(100, [
          { permission: "bash", pattern: "rm -rf *", action: "deny" },
          { permission: "bash", pattern: "git push --force*", action: "deny" },
        ]),
        patternPolicy(100, [
          { permission: "bash", pattern: "*", action: "ask" },
          { permission: "bash", pattern: "echo conformance", action: "allow" },
        ]),
      ]
      for (const ordered of [policies, [...policies].reverse()]) {
        const rules = engineRules(ordered)
        expect(engineDecision("bash", "echo conformance", rules)).toBe("allow")
        expect(engineDecision("bash", "rm -rf /", rules)).toBe("deny")
        expect(engineDecision("bash", "git push --force origin", rules)).toBe("deny")
        expect(engineDecision("bash", "ls", rules)).toBe("ask")
      }
    })

    it("console config builder and engine: tied role policies follow the same order", () => {
      const policies = [
        patternPolicy(
          2,
          [
            { permission: "bash", pattern: "rm *", action: "deny" },
            { permission: "bash", pattern: "*", action: "allow" },
          ],
          [ENGINEERING],
        ),
        patternPolicy(2, [{ permission: "bash", pattern: "curl *", action: "ask" }], [FINANCE]),
      ]
      const rules = engineRules(policies, { roleIds: [ENGINEERING, FINANCE], userId: null })
      expect(engineDecision("bash", "curl x", rules)).toBe("ask")
      expect(engineDecision("bash", "ls", rules)).toBe("allow")
    })

    it("console config builder and engine: an exception in one policy yields to a tied policy that names the same tool", () => {
      const rules = engineRules([
        patternPolicy(0, [
          { permission: "bash", pattern: "*", action: "deny" },
          { permission: "bash", pattern: "git status", action: "allow" },
        ]),
        patternPolicy(0, [{ permission: "bash", pattern: "git *", action: "ask" }]),
      ])
      expect(engineDecision("bash", "git status", rules)).toBe("deny")
      expect(engineDecision("bash", "git log", rules)).toBe("deny")
    })

    it("console config builder and engine: an exception in one policy holds when no tied policy names an overlapping tool", () => {
      const rules = engineRules([
        patternPolicy(0, [
          { permission: "bash", pattern: "*", action: "deny" },
          { permission: "bash", pattern: "git status", action: "allow" },
        ]),
        patternPolicy(0, [{ permission: "read", pattern: "*", action: "ask" }]),
      ])
      expect(engineDecision("bash", "git status", rules)).toBe("allow")
      expect(engineDecision("bash", "ls", rules)).toBe("deny")
      expect(engineDecision("read", "a.txt", rules)).toBe("ask")
    })

    it("console config builder and engine: overlapping tool globs in tied policies count as the same tool", () => {
      const rules = engineRules([
        patternPolicy(0, [
          { permission: "lookup_*", pattern: "*", action: "deny" },
          { permission: "*", pattern: "*", action: "allow" },
        ]),
        patternPolicy(0, [{ permission: "*_find", pattern: "*", action: "ask" }]),
      ])
      expect(engineDecision("lookup_find", "x", rules)).toBe("deny")
      expect(engineDecision("web_find", "x", rules)).toBe("ask")
      expect(engineDecision("webfetch", "x", rules)).toBe("allow")
    })

    it("gateway: a looser tied rule never outranks a stricter overlapping one", () => {
      const policies = [
        patternPolicy(0, [
          { permission: "lookup_*", pattern: "*", action: "deny" },
          { permission: "*", pattern: "*", action: "allow" },
        ]),
        patternPolicy(0, [{ permission: "lookup_find", pattern: "*", action: "ask" }]),
      ]
      for (const ordered of [policies, [...policies].reverse()]) {
        expect(gatewayAction("lookup_find", [], ordered, nobody)).toBe("deny")
        expect(gatewayAction("websearch", [], ordered, nobody)).toBe("allow")
      }
    })

    it("gateway: the owner example decides each call by the rule the console resolved for it", () => {
      expect(gatewayAction("bash", [], ownerExample, nobody, "rm -rf x")).toBe("deny")
      expect(gatewayAction("bash", [], ownerExample, nobody, "curl x")).toBe("ask")
      expect(gatewayAction("bash", [], ownerExample, nobody, "ls")).toBe("allow")
      expect(gatewayAction("webfetch", [], ownerExample, nobody)).toBe("allow")
      expect(isGatewayToolAllowedByPolicy("bash", orderedGatewayRules([], ownerExample, nobody))).toBe(true)
    })

    it("gateway and console config builder: a higher priority still decides over a tie", () => {
      const policies = [...ownerExample, patternPolicy(5, [{ permission: "bash", pattern: "curl *", action: "allow" }])]
      expect(engineDecision("bash", "curl x", engineRules(policies))).toBe("allow")
      expect(engineDecision("bash", "ls", engineRules(policies))).toBe("allow")
    })
  })

  it("ranks a policy with roles and users by how it reaches the caller", () => {
    const both = { roleIds: [ENGINEERING], userIds: [ALICE] }
    expect(policyScopeFor(both, { roleIds: [ENGINEERING], userId: ALICE })).toBe("user")
    expect(policyScopeFor(both, { roleIds: [ENGINEERING], userId: BOB })).toBe("role")
    expect(policyScopeFor(both, { roleIds: [FINANCE], userId: BOB })).toBeNull()
  })

  it("names a policy global only when it targets no role and no user", () => {
    expect(isGlobalPolicy({ roleIds: [], userIds: [] })).toBe(true)
    expect(isGlobalPolicy({ roleIds: null, userIds: null })).toBe(true)
    expect(isGlobalPolicy({ roleIds: [] })).toBe(true)
    expect(isGlobalPolicy({ roleIds: [ENGINEERING], userIds: [] })).toBe(false)
    expect(isGlobalPolicy({ roleIds: [], userIds: [ALICE] })).toBe(false)
    expect(policyScopeFor({ roleIds: [], userIds: [] }, { roleIds: [], userId: null })).toBe("global")
  })
})
