export namespace WindowsSddl {
  export class UntrustedDescriptorError extends Error {}

  export type Scope = "ancestor" | "parent" | "file"
  export type AceKind = "allow" | "deny" | "other"
  export type Ace = {
    readonly kind: AceKind
    readonly inheritOnly: boolean
    readonly mask: number
    readonly sid: string
  }
  export type Descriptor = { readonly owner: string; readonly aces: readonly Ace[] | null }

  const TRUSTED_SIDS: ReadonlySet<string> = new Set([
    "S-1-5-18",
    "S-1-5-32-544",
    "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
  ])

  const SID_ALIASES: ReadonlyMap<string, string> = new Map([
    ["SY", "S-1-5-18"],
    ["BA", "S-1-5-32-544"],
    ["BU", "S-1-5-32-545"],
    ["BG", "S-1-5-32-546"],
    ["PU", "S-1-5-32-547"],
    ["AU", "S-1-5-11"],
    ["WD", "S-1-1-0"],
    ["CO", "S-1-3-0"],
    ["CG", "S-1-3-1"],
    ["IU", "S-1-5-4"],
    ["NU", "S-1-5-2"],
    ["SU", "S-1-5-6"],
    ["PS", "S-1-5-10"],
    ["AN", "S-1-5-7"],
    ["LS", "S-1-5-19"],
    ["NS", "S-1-5-20"],
    ["RC", "S-1-5-12"],
    ["OW", "S-1-3-4"],
    ["AC", "S-1-15-2-1"],
  ])

  const RIGHT_CODES: ReadonlyMap<string, number> = new Map([
    ["GA", 0x10000000],
    ["GX", 0x20000000],
    ["GW", 0x40000000],
    ["GR", 0x80000000],
    ["MA", 0x02000000],
    ["SD", 0x00010000],
    ["RC", 0x00020000],
    ["WD", 0x00040000],
    ["WO", 0x00080000],
    ["FA", 0x001f01ff],
    ["FR", 0x00120089],
    ["FW", 0x00120116],
    ["FX", 0x001200a0],
    ["KA", 0x000f003f],
    ["KR", 0x00020019],
    ["KW", 0x00020006],
    ["KX", 0x00020019],
    ["CC", 0x00000001],
    ["DC", 0x00000002],
    ["LC", 0x00000004],
    ["SW", 0x00000008],
    ["RP", 0x00000010],
    ["WP", 0x00000020],
    ["DT", 0x00000040],
    ["LO", 0x00000080],
    ["CR", 0x00000100],
  ])

  const DELETE = 0x00010000
  const WRITE_DAC = 0x00040000
  const WRITE_OWNER = 0x00080000
  const MAXIMUM_ALLOWED = 0x02000000
  const GENERIC_ALL = 0x10000000
  const GENERIC_WRITE = 0x40000000
  const FILE_WRITE_DATA = 0x0002
  const FILE_APPEND_DATA = 0x0004
  const FILE_WRITE_EA = 0x0010
  const FILE_DELETE_CHILD = 0x0040
  const FILE_WRITE_ATTRIBUTES = 0x0100
  const CONTROL_RIGHTS = DELETE | WRITE_DAC | WRITE_OWNER | MAXIMUM_ALLOWED | GENERIC_ALL | GENERIC_WRITE
  const ANCESTOR_DANGER = CONTROL_RIGHTS | FILE_DELETE_CHILD
  const OBJECT_DANGER =
    CONTROL_RIGHTS | FILE_WRITE_DATA | FILE_APPEND_DATA | FILE_WRITE_EA | FILE_DELETE_CHILD | FILE_WRITE_ATTRIBUTES

  const DENY_TYPES: ReadonlySet<string> = new Set(["D", "OD", "XD", "ZD"])
  const OWNER = /^O:(S-1-[0-9-]+|[A-Z]{2})/
  const ACE = /\(([^()]*)\)/g
  const ACE_LIST = /^D:([A-Z]*)((?:\([^()]*\))*)$/

  function refuse(reason: string): never {
    throw new UntrustedDescriptorError(reason)
  }

  function sid(raw: string): string {
    if (raw.startsWith("S-1-")) return raw
    return SID_ALIASES.get(raw) ?? refuse(`unknown account alias ${raw}`)
  }

  function rights(raw: string): number {
    if (/^0x[0-9a-fA-F]+$/.test(raw)) return Number.parseInt(raw.slice(2), 16) >>> 0
    if (raw.length === 0 || raw.length % 2 !== 0) refuse(`unreadable access rights ${raw}`)
    const codes = raw.match(/.{2}/g) ?? []
    return codes.reduce((mask, code) => (mask | (RIGHT_CODES.get(code) ?? refuse(`unknown right ${code}`))) >>> 0, 0)
  }

  function kindOf(type: string): AceKind {
    if (type === "A") return "allow"
    return DENY_TYPES.has(type) ? "deny" : "other"
  }

  function ace(body: string): Ace {
    const fields = body.split(";")
    if (fields.length !== 6) refuse(`unreadable access entry (${body})`)
    const [type = "", flags = "", mask = "", , , account = ""] = fields
    return { kind: kindOf(type), inheritOnly: flags.includes("IO"), mask: rights(mask), sid: sid(account) }
  }

  function aceList(text: string): readonly Ace[] | null {
    if (text === "" || text === "D:NO_ACCESS_CONTROL") return null
    const match = ACE_LIST.exec(text)
    if (!match) refuse("unreadable access control list")
    return [...(match[2] ?? "").matchAll(ACE)].map((entry) => ace(entry[1] ?? ""))
  }

  export function parse(sddl: string): Descriptor {
    const owner = OWNER.exec(sddl)
    if (!owner) refuse("the descriptor names no owner")
    const rest = sddl.slice(owner[0].length)
    const groupless = rest.replace(/^G:(S-1-[0-9-]+|[A-Z]{2})/, "")
    return { owner: sid(owner[1] ?? ""), aces: aceList(groupless) }
  }

  function danger(scope: Scope): number {
    return scope === "ancestor" ? ANCESTOR_DANGER : OBJECT_DANGER
  }

  export function trusted(account: string): boolean {
    return TRUSTED_SIDS.has(account)
  }

  export function evaluate(sddl: string, scope: Scope): void {
    const descriptor = parse(sddl)
    if (!trusted(descriptor.owner)) refuse("the object is not owned by SYSTEM, Administrators or TrustedInstaller")
    if (!descriptor.aces) refuse("the object has no access control list")
    for (const entry of descriptor.aces.filter((candidate) => !candidate.inheritOnly)) {
      if (entry.kind === "other") refuse("the object has an access rule that cannot be verified")
      if (entry.kind === "allow" && !trusted(entry.sid) && (entry.mask & danger(scope)) !== 0) {
        refuse("the object is writable by a non-administrator")
      }
    }
  }
}
