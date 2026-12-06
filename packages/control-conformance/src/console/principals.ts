import { createHmac, randomBytes } from "node:crypto"
import { bind, bindSecret, rememberSecret, type RenderScope } from "../case/render"
import { ControlCase } from "../case/schema"
import type { FakeIdpScript } from "../fakes/schema"
import { signInThroughIdp } from "../fakes/idp-client"
import { ConsoleClient, pick } from "../stack/console-client"
import { loopbackSource } from "../stack/loopback-http"
import { signInAsWebui } from "../webui/sign-in"
import { onboardLocalUser, TUI_CLIENT } from "./onboard"

export const PRINCIPAL_DOMAIN = "conformance.example.com"

export type Principal = {
  readonly name: string
  readonly id: string
  readonly email: string
  readonly password: string
  readonly roleIds: readonly string[]
  readonly departmentId: string | null
}

export type PrincipalRecord = Principal & { readonly bearer: string; readonly source: string }

export type IdpPrincipalRecord = {
  readonly name: string
  readonly user: string
  readonly sub: string
  readonly email: string
  readonly webuiClientId: string
  readonly webuiAudience: string
  readonly agentClientId: string
}

export function principalPassword(
  controlToken: string,
  caseId: string,
  name: string,
  stage: "temporary" | "final",
): string {
  const digest = createHmac("sha256", controlToken).update(`principal:${stage}:${caseId}:${name}`).digest("base64url")
  return `${digest.slice(0, 28)}Aa1!`
}

export function principalEmail(name: string, runTag: string): string {
  return `cc-${name.toLowerCase()}-${runTag}@${PRINCIPAL_DOMAIN}`
}

export function newRunTag(): string {
  return randomBytes(4).toString("hex")
}

function created(result: { readonly status: number; readonly body: unknown }, what: string): string {
  const id = pick(result.body, "data.id")
  if (result.status >= 300 || typeof id !== "string")
    throw new Error(`creating ${what} answered ${result.status}: ${JSON.stringify(result.body).slice(0, 300)}`)
  return id
}

type Undo = { readonly what: string; readonly run: () => Promise<{ readonly status: number }> }

export class Principals {
  private readonly records = new Map<string, PrincipalRecord>()
  private readonly idpRecords = new Map<string, IdpPrincipalRecord>()
  private readonly sessions = new Map<string, ConsoleClient>()
  private readonly undo: Undo[] = []
  readonly runTag = newRunTag()

  constructor(
    private readonly owner: ConsoleClient,
    private readonly consoleUrl: string,
    private readonly controlToken: string,
    private readonly caseId: string,
    private readonly scope: RenderScope,
    private readonly idp: { readonly base: string; readonly caFile: string | null } | null = null,
  ) {}

  names(): readonly string[] {
    return [...this.records.keys(), ...this.idpRecords.keys()]
  }

  get(name: string): PrincipalRecord {
    const record = this.records.get(name)
    if (record === undefined) {
      if (this.idpRecords.has(name))
        throw new Error(`the principal ${name} signs in through the fake identity provider and has no console account`)
      throw new Error(`the principal ${name} was not created`)
    }
    return record
  }

  isIdp(name: string): boolean {
    return this.idpRecords.has(name)
  }

  async createAll(
    specs: Readonly<Record<string, ControlCase.Principal>>,
    idpUsers: Readonly<Record<string, FakeIdpScript.User>> = {},
  ): Promise<void> {
    for (const [name, spec] of Object.entries(specs)) {
      if (ControlCase.isIdpPrincipal(spec)) this.createIdp(name, spec, idpUsers)
      else await this.create(name, spec)
    }
  }

  private createIdp(
    name: string,
    spec: ControlCase.IdpPrincipal,
    idpUsers: Readonly<Record<string, FakeIdpScript.User>>,
  ): void {
    const user = idpUsers[spec.idp.user]
    if (user === undefined) throw new Error(`the fake identity provider does not script the user ${spec.idp.user}`)
    const record = {
      name,
      user: spec.idp.user,
      sub: user.sub,
      email: user.email,
      webuiClientId: spec.idp.webuiClientId,
      webuiAudience: spec.idp.webuiAudience,
      agentClientId: spec.idp.agentClientId,
    }
    this.idpRecords.set(name, record)
    bind(this.scope, "principal", `${name}.email`, record.email)
    bind(this.scope, "principal", `${name}.sub`, record.sub)
  }

  private async idpToken(
    record: IdpPrincipalRecord,
    client: { readonly clientId: string; readonly audience?: string },
    label: string,
  ): Promise<string> {
    if (this.idp === null) throw new Error(`the principal ${record.name} needs the fake identity provider`)
    const tokens = await signInThroughIdp({
      issuer: this.idp.base,
      user: record.user,
      ...client,
      caFile: this.idp.caFile,
    })
    rememberSecret(this.scope, `principal:${record.name}.${label}`, tokens.accessToken)
    rememberSecret(this.scope, `principal:${record.name}.${label}.refresh`, tokens.refreshToken)
    return tokens.accessToken
  }

  private async create(name: string, spec: ControlCase.LocalPrincipal): Promise<void> {
    const email = principalEmail(name, this.runTag)
    const temporaryPassword = principalPassword(this.controlToken, this.caseId, name, "temporary")
    const password = principalPassword(this.controlToken, this.caseId, name, "final")
    rememberSecret(this.scope, `principal:${name}.temporaryPassword`, temporaryPassword)
    rememberSecret(this.scope, `principal:${name}.password`, password)
    const id = created(
      await this.owner.call("POST", "/api/v1/users", { email, password: temporaryPassword }),
      `the user for ${name}`,
    )
    this.undo.push({ what: `user ${name}`, run: () => this.owner.call("DELETE", `/api/v1/users/${id}`) })
    const roleIds = await this.createRoles(name, id, spec.roles)
    const departmentId = spec.department === undefined ? null : await this.joinDepartment(name, id, spec.department)
    const source = loopbackSource(email)
    const bearer = await onboardLocalUser(this.consoleUrl, { email, temporaryPassword, password }, TUI_CLIENT, source)
    rememberSecret(this.scope, `principal:${name}.bearer`, bearer)
    const record = { name, id, email, password, roleIds, departmentId, bearer, source }
    this.records.set(name, record)
    this.bindRecord(record)
  }

  private bindRecord(record: PrincipalRecord): void {
    bind(this.scope, "principal", `${record.name}.id`, record.id)
    bind(this.scope, "principal", `${record.name}.email`, record.email)
    bindSecret(this.scope, "principal", `${record.name}.password`, record.password)
    record.roleIds.forEach((roleId, index) => bind(this.scope, "principal", `${record.name}.role${index}`, roleId))
    if (record.departmentId !== null) bind(this.scope, "principal", `${record.name}.departmentId`, record.departmentId)
  }

  private async createRoles(
    name: string,
    userId: string,
    roles: readonly ControlCase.PrincipalRole[],
  ): Promise<string[]> {
    const ids: string[] = []
    for (const role of roles) {
      const roleId = created(
        await this.owner.call("POST", "/api/v1/roles", {
          name: `${role.name} ${this.runTag}`,
          permissions: role.permissions,
          applicability: "explicit_subjects",
          assignedUserIds: [userId],
        }),
        `the role ${role.name} for ${name}`,
      )
      this.undo.push({ what: `role ${role.name}`, run: () => this.owner.call("DELETE", `/api/v1/roles/${roleId}`) })
      ids.push(roleId)
    }
    return ids
  }

  private async joinDepartment(name: string, userId: string, department: { readonly name: string }): Promise<string> {
    const departmentId = created(
      await this.owner.call("POST", "/api/v1/departments", {
        name: `${department.name} ${this.runTag}`,
        code: `CC-${this.runTag}-${name}`.slice(0, 64),
        costCentre: `CC-${this.runTag}`,
      }),
      `the department for ${name}`,
    )
    this.undo.push({
      what: `department ${department.name}`,
      run: () => this.owner.call("POST", `/api/v1/departments/${departmentId}/archival`),
    })
    const joined = await this.owner.call("PATCH", `/api/v1/users/${userId}/departments`, { departmentId })
    if (joined.status >= 300) throw new Error(`placing ${name} in a department answered ${joined.status}`)
    return departmentId
  }

  async session(name: string): Promise<ConsoleClient> {
    const existing = this.sessions.get(name)
    if (existing !== undefined) return existing
    const record = this.get(name)
    const client = new ConsoleClient(this.consoleUrl, record.source)
    const result = await client.signInWith(record.email, record.password)
    if (result.status >= 300)
      throw new Error(`${name} could not open a console session (${result.status} ${result.errorCode ?? ""})`)
    client
      .sessionSecrets()
      .forEach((value, index) => rememberSecret(this.scope, `principal:${name}.session.${index}`, value))
    this.sessions.set(name, client)
    return client
  }

  async appToken(name: string): Promise<string> {
    const idp = this.idpRecords.get(name)
    if (idp !== undefined) return this.idpToken(idp, { clientId: idp.agentClientId }, "appToken")
    return this.get(name).bearer
  }

  async webuiToken(name: string): Promise<string> {
    const idp = this.idpRecords.get(name)
    if (idp !== undefined)
      return this.idpToken(idp, { clientId: idp.webuiClientId, audience: idp.webuiAudience }, "webuiToken")
    const record = this.get(name)
    const token = await signInAsWebui(this.consoleUrl, record.email, record.password, record.source)
    rememberSecret(this.scope, `principal:${name}.webuiToken`, token)
    return token
  }

  async cleanup(): Promise<string[]> {
    const failures: string[] = []
    for (const step of this.undo.splice(0).reverse()) {
      const result = await step.run().catch(() => ({ status: 0 }))
      if (result.status >= 300 || result.status === 0)
        failures.push(`cleaning up ${step.what} answered ${result.status}`)
    }
    this.records.clear()
    this.idpRecords.clear()
    this.sessions.clear()
    return failures
  }
}
