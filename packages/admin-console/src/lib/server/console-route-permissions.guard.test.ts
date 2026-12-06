import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { legacyAdminPermissionUses } from "../../../test-support/legacy-admin-permission"
import { isCataloguedFlag, requiresConsoleAccess } from "#lib/role-permission-catalogue.ts"
import {
  CLIENT_ROUTE_ADMIN_HANDLERS,
  DELEGATES,
  EXEMPT_FILES,
  EXEMPT_PREFIXES,
  clientAudience,
  exemptTableRows,
  OWNER_STEP_UP,
  PACKAGE_ROOT,
  SIGNED_IN,
  mappingTableRows,
  routeInventory,
} from "./console-route-inventory.test-support"

const REPO_ROOT = join(PACKAGE_ROOT, "..", "..")
const ROLES_GUIDE = join(REPO_ROOT, "docs", "architecture", "admin-console", "admin-guide", "roles.md")
const HAS_ROLES_GUIDE = existsSync(ROLES_GUIDE)

const SCANNED = [
  "packages/admin-console/src",
  "packages/admin-console/scripts",
  "scripts",
  "packages/platform-core/src",
]

const inventory = routeInventory()

describe("console route permission map", () => {
  it("maps every route file to a permission gate or an explicit exemption (deny by default)", () => {
    expect(inventory.filter((gate) => gate.kind === "unmapped").map((gate) => gate.file)).toEqual([])
  })

  it("keeps no stale exemptions", () => {
    const stale = Object.keys(EXEMPT_FILES).filter(
      (file) => inventory.find((gate) => gate.file === file)?.kind !== "exempt",
    )
    expect(stale).toEqual([])
  })

  it("keeps no stale exempt prefixes", () => {
    const stale = EXEMPT_PREFIXES.filter((entry) => !inventory.some((gate) => gate.file.startsWith(entry.prefix)))
    expect(stale.map((entry) => entry.prefix)).toEqual([])
  })

  it("gates only on catalogued permissions", () => {
    const unknown = inventory.flatMap((gate) =>
      gate.kind === "permission"
        ? gate.handlers.flatMap((handler) =>
            handler.requirements
              .flat()
              .filter((key) => key !== SIGNED_IN && key !== OWNER_STEP_UP && !isCataloguedFlag(key))
              .map((key) => `${gate.file} ${handler.method}: ${key}`),
          )
        : [],
    )
    expect(unknown).toEqual([])
  })

  it("requires console_access on every permission-gated handler, whatever the credential", () => {
    const open = inventory.flatMap((gate) =>
      gate.kind === "permission"
        ? gate.handlers.flatMap((handler) =>
            handler.requirements
              .filter((requirement) => !requirement.every((key) => key === OWNER_STEP_UP || requiresConsoleAccess(key)))
              .filter((requirement) => !(requirement.length === 1 && requirement[0] === SIGNED_IN))
              .map((requirement) => `${gate.file} ${handler.method}: ${requirement.join(" | ")}`),
          )
        : [],
    )
    expect(open).toEqual([])
  })

  it("keeps client and self-service routes free of console permission gates", () => {
    const gated = inventory.flatMap((gate) =>
      gate.kind === "permission" && clientAudience(gate.file)
        ? gate.handlers
            .filter((handler) => handler.requirements.some((requirement) => requirement.some(requiresConsoleAccess)))
            .map((handler) => `${gate.file} ${handler.method}`)
            .filter((key) => !CLIENT_ROUTE_ADMIN_HANDLERS[key])
        : [],
    )
    expect(gated).toEqual([])
  })

  it("keeps no stale client-route admin handlers", () => {
    const listed = new Set(
      inventory.flatMap((gate) =>
        gate.kind === "permission" ? gate.handlers.map((handler) => `${gate.file} ${handler.method}`) : [],
      ),
    )
    expect(Object.keys(CLIENT_ROUTE_ADMIN_HANDLERS).filter((key) => !listed.has(key))).toEqual([])
  })

  it("points every delegate at a module that really checks a permission", () => {
    const missing = DELEGATES.filter((delegate) => {
      const text = readFileSync(join(PACKAGE_ROOT, delegate.module), "utf8")
      return !/requireRole\(|requireOperator|requireHiveMindOperator|requireSteppedUpOwner/.test(text)
    }).map((delegate) => delegate.module)
    expect(missing).toEqual([])
  })

  it.skipIf(!HAS_ROLES_GUIDE)("documents exactly the exempt routes in the roles guide", () => {
    const cells = (row: string): string =>
      row
        .split("|")
        .map((cell) => cell.trim())
        .join("|")
    const text = readFileSync(ROLES_GUIDE, "utf8")
    const section = text.slice(text.indexOf("### Exempt routes"), text.indexOf("## Subject IDs"))
    const documented = section
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .map(cells)
      .sort()
    expect(documented).toEqual(exemptTableRows(inventory).map(cells).sort())
  })

  it.skipIf(!HAS_ROLES_GUIDE)("documents every gated handler in the roles guide", () => {
    const cells = (row: string): string =>
      row
        .split("|")
        .map((cell) => cell.trim())
        .join("|")
    const guide = new Set(readFileSync(ROLES_GUIDE, "utf8").split("\n").map(cells))
    expect(mappingTableRows(inventory).filter((row) => !guide.has(cells(row)))).toEqual([])
  })
})

describe("permission helpers", () => {
  it("route every console permission check through the console access gate", () => {
    const helpers = ["src/lib/server/auth.ts", "src/lib/server/department-auth.ts"]
    const ungated = helpers.filter(
      (file) => !readFileSync(join(PACKAGE_ROOT, file), "utf8").includes("PermissionGate.verdict("),
    )
    expect(ungated).toEqual([])
  })
})

describe("the retired admin permission", () => {
  it("is not read, granted or required anywhere outside tests", () => {
    expect(legacyAdminPermissionUses(REPO_ROOT, SCANNED)).toEqual([])
  })
})
