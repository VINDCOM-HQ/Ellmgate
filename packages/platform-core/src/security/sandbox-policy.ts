import z from "zod"

export namespace SandboxPolicy {
  export const MAX_ALLOW_LIST = 100

  export const Mode = z.enum(["off", "workspace", "strict"])
  export type Mode = z.infer<typeof Mode>

  export const Scope = z.enum(["hostname", "group", "user", "local"])
  export type Scope = z.infer<typeof Scope>

  export const MODE_STRICTNESS: Readonly<Record<Mode, number>> = {
    off: 0,
    workspace: 1,
    strict: 2,
  }

  export const SCOPE_PRECEDENCE: Readonly<Record<Scope, number>> = {
    hostname: 4,
    group: 3,
    user: 2,
    local: 1,
  }

  export const MODE_DESCRIPTIONS: Readonly<Record<Mode, string>> = {
    off: "No sandboxing — commands run with the user's full privileges",
    workspace: "Filesystem writes restricted to the project workspace; network allowed",
    strict: "Workspace-only writes, no network access, no privilege escalation",
  }

  export const Spec = z
    .object({
      mode: Mode,
      allowNetwork: z.boolean().default(false),
      allowHosts: z
        .array(z.string().min(1).max(253))
        .default([])
        .describe("DNS names or IP literals permitted in strict mode"),
      allowPaths: z
        .array(z.string().min(1).max(4096))
        .default([])
        .describe("Absolute paths additionally read-writable on top of the workspace"),
    })
    .meta({ ref: "SandboxSpec" })
  export type Spec = z.infer<typeof Spec>

  export const Entry = z
    .object({
      scope: Scope.exclude(["local"]),
      scopeId: z.string().min(1).max(255),
      spec: Spec,
    })
    .meta({ ref: "SandboxEntry" })
  export type Entry = z.infer<typeof Entry>

  export const Resolution = z
    .object({
      spec: Spec,
      enforced: z.boolean(),
      enforcedBy: Scope.nullable(),
      enforcedByDetail: z.string().nullable(),
      applied: z.array(Entry).default([]),
    })
    .meta({ ref: "SandboxResolution" })
  export type Resolution = z.infer<typeof Resolution>

  export const DEFAULT_SPEC: Spec = {
    mode: "off",
    allowNetwork: true,
    allowHosts: [],
    allowPaths: [],
  }

  export const WORKSPACE_SPEC: Spec = {
    mode: "workspace",
    allowNetwork: true,
    allowHosts: [],
    allowPaths: [],
  }

  export const STRICT_SPEC: Spec = {
    mode: "strict",
    allowNetwork: false,
    allowHosts: [],
    allowPaths: [],
  }

  export interface ResolveInput {
    hostname?: string
    groupIds: readonly string[]
    userId: string
    entries: readonly Entry[]
    localPreference?: Spec
  }

  function normaliseList(items: readonly string[], max = MAX_ALLOW_LIST): string[] {
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of items) {
      if (out.length >= max) break
      if (typeof raw !== "string") continue
      const v = raw.trim()
      if (!v || seen.has(v)) continue
      seen.add(v)
      out.push(v)
    }
    return out
  }

  function mergeSpec(a: Spec, b: Spec): Spec {
    const mode = MODE_STRICTNESS[a.mode] >= MODE_STRICTNESS[b.mode] ? a.mode : b.mode
    const allowNetwork = a.allowNetwork && b.allowNetwork
    const aHosts = new Set(normaliseList(a.allowHosts))
    const bHosts = new Set(normaliseList(b.allowHosts))
    const aPaths = new Set(normaliseList(a.allowPaths))
    const bPaths = new Set(normaliseList(b.allowPaths))
    return {
      mode,
      allowNetwork,
      allowHosts: [...aHosts].filter((h) => bHosts.has(h)).sort(),
      allowPaths: [...aPaths].filter((p) => bPaths.has(p)).sort(),
    }
  }

  export function resolve(input: ResolveInput): Resolution {
    const groupSet = new Set(input.groupIds)
    const hostnameLc = input.hostname?.trim().toLowerCase()

    const applied: Entry[] = []
    for (const entry of input.entries) {
      const scopeIdLc = entry.scopeId.trim().toLowerCase()
      if (!scopeIdLc) continue
      switch (entry.scope) {
        case "hostname":
          if (hostnameLc && scopeIdLc === hostnameLc) applied.push(entry)
          break
        case "group":
          if (groupSet.has(entry.scopeId)) applied.push(entry)
          break
        case "user":
          if (scopeIdLc === input.userId.trim().toLowerCase()) applied.push(entry)
          break
      }
    }

    applied.sort((a, b) => {
      const precDelta = SCOPE_PRECEDENCE[b.scope] - SCOPE_PRECEDENCE[a.scope]
      if (precDelta !== 0) return precDelta
      return MODE_STRICTNESS[b.spec.mode] - MODE_STRICTNESS[a.spec.mode]
    })

    if (applied.length === 0) {
      const fallback = input.localPreference ?? DEFAULT_SPEC
      return {
        spec: {
          mode: fallback.mode,
          allowNetwork: fallback.allowNetwork,
          allowHosts: normaliseList(fallback.allowHosts),
          allowPaths: normaliseList(fallback.allowPaths),
        },
        enforced: false,
        enforcedBy: "local",
        enforcedByDetail: null,
        applied: [],
      }
    }

    const merged = applied.reduce<Spec>((acc, entry) => mergeSpec(acc, entry.spec), applied[0]!.spec)
    const top = applied[0]!

    return {
      spec: merged,
      enforced: true,
      enforcedBy: top.scope,
      enforcedByDetail: top.scopeId,
      applied,
    }
  }

  export function resolveFromMatches(matches: readonly Entry[], localPreference?: Spec): Resolution {
    const applied = [...matches].sort((a, b) => {
      const precDelta = SCOPE_PRECEDENCE[b.scope] - SCOPE_PRECEDENCE[a.scope]
      if (precDelta !== 0) return precDelta
      return MODE_STRICTNESS[b.spec.mode] - MODE_STRICTNESS[a.spec.mode]
    })

    if (applied.length === 0) {
      const fallback = localPreference ?? DEFAULT_SPEC
      return {
        spec: {
          mode: fallback.mode,
          allowNetwork: fallback.allowNetwork,
          allowHosts: normaliseList(fallback.allowHosts),
          allowPaths: normaliseList(fallback.allowPaths),
        },
        enforced: false,
        enforcedBy: "local",
        enforcedByDetail: null,
        applied: [],
      }
    }

    const merged = applied.reduce<Spec>((acc, entry) => mergeSpec(acc, entry.spec), applied[0]!.spec)
    const top = applied[0]!

    return {
      spec: merged,
      enforced: true,
      enforcedBy: top.scope,
      enforcedByDetail: top.scopeId,
      applied,
    }
  }

  export function applyLocalOverride(resolution: Resolution, localPref: Spec | undefined): Resolution {
    if (!localPref) return resolution
    if (resolution.enforced) {
      if (MODE_STRICTNESS[localPref.mode] > MODE_STRICTNESS[resolution.spec.mode]) {
        return {
          ...resolution,
          spec: mergeSpec(resolution.spec, localPref),
        }
      }
      return resolution
    }
    return {
      spec: {
        mode: localPref.mode,
        allowNetwork: localPref.allowNetwork,
        allowHosts: normaliseList(localPref.allowHosts),
        allowPaths: normaliseList(localPref.allowPaths),
      },
      enforced: false,
      enforcedBy: "local",
      enforcedByDetail: null,
      applied: [],
    }
  }

  export function isLocked(resolution: Resolution): boolean {
    return resolution.enforced && resolution.spec.mode !== "off"
  }
}
