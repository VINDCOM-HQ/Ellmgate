import { describe, expect, it } from "bun:test"
import { WindowsSddl } from "./windows-sddl"

const TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
const PROGRAM_FILES = `O:${TRUSTED_INSTALLER}D:PAI(A;;FA;;;${TRUSTED_INSTALLER})(A;CIIO;GA;;;${TRUSTED_INSTALLER})(A;;0x1301bf;;;SY)(A;OICIIO;GA;;;SY)(A;;0x1301bf;;;BA)(A;OICIIO;GA;;;BA)(A;;0x1200a9;;;BU)(A;OICIIO;GXGR;;;BU)(A;OICIIO;GA;;;CO)`
const VOLUME_ROOT =
  "O:SYD:PAI(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICIIO;GA;;;CO)(A;OICI;0x1200a9;;;BU)(A;CI;LC;;;AU)(A;CIIO;DC;;;AU)"
const INSTALLED_FILE = "O:BAD:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;0x1200a9;;;BU)"

describe("WindowsSddl.parse", () => {
  it("reads the owner and the access entries, translating aliases to SIDs", () => {
    const parsed = WindowsSddl.parse("O:BAD:PAI(A;OICI;FA;;;SY)(D;;WD;;;WD)")
    expect(parsed.owner).toBe("S-1-5-32-544")
    expect(parsed.aces).toEqual([
      { kind: "allow", inheritOnly: false, mask: 0x1f01ff, sid: "S-1-5-18" },
      { kind: "deny", inheritOnly: false, mask: 0x40000, sid: "S-1-1-0" },
    ])
  })

  it("reads hexadecimal and combined rights", () => {
    const parsed = WindowsSddl.parse("O:SYD:(A;OICIIO;GXGR;;;BU)(A;;0x1200a9;;;BU)")
    expect(parsed.aces?.map((ace) => ace.mask)).toEqual([0xa0000000, 0x1200a9])
    expect(parsed.aces?.[0]?.inheritOnly).toBe(true)
  })

  it("reports a missing list of access entries as having none", () => {
    expect(WindowsSddl.parse("O:SYD:NO_ACCESS_CONTROL").aces).toBeNull()
    expect(WindowsSddl.parse("O:SY").aces).toBeNull()
  })

  it("refuses a descriptor it cannot read", () => {
    expect(() => WindowsSddl.parse("D:(A;;FA;;;SY)")).toThrow(WindowsSddl.UntrustedDescriptorError)
    expect(() => WindowsSddl.parse("O:SYD:(A;;QQ;;;SY)")).toThrow(WindowsSddl.UntrustedDescriptorError)
    expect(() => WindowsSddl.parse("O:SYD:(A;;FA;;SY)")).toThrow(WindowsSddl.UntrustedDescriptorError)
    expect(() => WindowsSddl.parse("O:SYD:(A;;FA;;;SY")).toThrow(WindowsSddl.UntrustedDescriptorError)
  })
})

const OBSERVED_VOLUME_ROOT = `O:${TRUSTED_INSTALLER}D:PAI(A;;LC;;;AU)(A;OICIIO;SDGXGWGR;;;AU)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)(A;;0x1000a1;;;S-1-15-3-65536-1888954469-739942743-1668119174-2468466756-4239452838-1296943325-355587736-700089176)`
const OBSERVED_PROGRAM_FILES = `O:${TRUSTED_INSTALLER}D:PAI(A;OICIIO;GA;;;CO)(A;OICIIO;GA;;;SY)(A;;0x1301bf;;;SY)(A;OICIIO;GA;;;BA)(A;;0x1301bf;;;BA)(A;OICIIO;GXGR;;;BU)(A;;0x1200a9;;;BU)(A;CIIO;GA;;;${TRUSTED_INSTALLER})(A;;FA;;;${TRUSTED_INSTALLER})(A;;0x1200a9;;;AC)(A;OICIIO;GXGR;;;AC)(A;;0x1200a9;;;S-1-15-2-2)(A;OICIIO;GXGR;;;S-1-15-2-2)`

describe("WindowsSddl.evaluate", () => {
  it("accepts the descriptors read from a stock Windows 11 volume root and Program Files", () => {
    expect(() => WindowsSddl.evaluate(OBSERVED_VOLUME_ROOT, "ancestor")).not.toThrow()
    expect(() => WindowsSddl.evaluate(OBSERVED_PROGRAM_FILES, "ancestor")).not.toThrow()
  })

  it("accepts the stock Program Files, volume root and installed file descriptors", () => {
    expect(() => WindowsSddl.evaluate(VOLUME_ROOT, "ancestor")).not.toThrow()
    expect(() => WindowsSddl.evaluate(PROGRAM_FILES, "ancestor")).not.toThrow()
    expect(() => WindowsSddl.evaluate(PROGRAM_FILES, "parent")).not.toThrow()
    expect(() => WindowsSddl.evaluate(INSTALLED_FILE, "file")).not.toThrow()
  })

  it("refuses an object not owned by SYSTEM, Administrators or TrustedInstaller", () => {
    expect(() => WindowsSddl.evaluate("O:S-1-5-21-1-2-3-1001D:(A;;FA;;;SY)", "file")).toThrow(/not owned/)
    expect(() => WindowsSddl.evaluate("O:BUD:(A;;FA;;;SY)", "file")).toThrow(/not owned/)
  })

  it("refuses an object without an access control list", () => {
    expect(() => WindowsSddl.evaluate("O:SYD:NO_ACCESS_CONTROL", "file")).toThrow(/no access control list/)
  })

  it("refuses write access for an ordinary user on the folder or the file", () => {
    expect(() => WindowsSddl.evaluate("O:SYD:(A;;FA;;;SY)(A;;0x1301bf;;;BU)", "parent")).toThrow(/writable/)
    expect(() => WindowsSddl.evaluate("O:SYD:(A;;FA;;;SY)(A;;FW;;;AU)", "file")).toThrow(/writable/)
    expect(() => WindowsSddl.evaluate("O:SYD:(A;;FA;;;SY)(A;;GW;;;S-1-5-21-1-2-3-1001)", "file")).toThrow(/writable/)
  })

  it("lets an ancestor folder grant subfolder creation but not deletion of children or control", () => {
    expect(() => WindowsSddl.evaluate("O:SYD:(A;;FA;;;SY)(A;CI;LC;;;AU)", "ancestor")).not.toThrow()
    expect(() => WindowsSddl.evaluate("O:SYD:(A;;FA;;;SY)(A;CI;LC;;;AU)", "parent")).toThrow(/writable/)
    expect(() => WindowsSddl.evaluate("O:SYD:(A;;FA;;;SY)(A;;DT;;;AU)", "ancestor")).toThrow(/writable/)
    expect(() => WindowsSddl.evaluate("O:SYD:(A;;FA;;;SY)(A;;WD;;;AU)", "ancestor")).toThrow(/writable/)
  })

  it("ignores inherit-only and deny entries", () => {
    expect(() => WindowsSddl.evaluate("O:SYD:(A;OICIIO;GA;;;CO)(D;;FA;;;WD)(A;;FA;;;SY)", "file")).not.toThrow()
  })

  it("refuses an access entry type it cannot verify", () => {
    expect(() => WindowsSddl.evaluate("O:SYD:(A;;FA;;;SY)(OA;;FA;;;AU)", "file")).toThrow(/cannot be verified/)
  })
})
