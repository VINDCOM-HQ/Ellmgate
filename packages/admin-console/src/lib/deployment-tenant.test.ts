import { describe, it, expect } from "bun:test"
import { deploymentTenantAdmission } from "./deployment-tenant"

describe("deploymentTenantAdmission", () => {
  it("adopts the first directory a fresh deployment sees", () => {
    expect(deploymentTenantAdmission({ adoptedDirectoryId: null, presentedDirectoryId: "dir-a" })).toBe("adopt")
  })

  it("reuses the adopted tenant when the same directory returns", () => {
    expect(deploymentTenantAdmission({ adoptedDirectoryId: "dir-a", presentedDirectoryId: "dir-a" })).toBe("reuse")
  })

  it("refuses a second directory once the deployment has adopted one", () => {
    expect(deploymentTenantAdmission({ adoptedDirectoryId: "dir-a", presentedDirectoryId: "dir-b" })).toBe("refuse")
  })

  it("treats a differently cased or padded directory id as the same one", () => {
    expect(
      deploymentTenantAdmission({
        adoptedDirectoryId: "2F81BC02-4F03-492E-A06B-2E49AFD0CBB9",
        presentedDirectoryId: "  2f81bc02-4f03-492e-a06b-2e49afd0cbb9  ",
      }),
    ).toBe("reuse")
  })

  it("refuses an empty presented directory rather than adopting it", () => {
    expect(deploymentTenantAdmission({ adoptedDirectoryId: "dir-a", presentedDirectoryId: "   " })).toBe("refuse")
  })

  it("does not adopt an empty directory on a fresh deployment", () => {
    expect(deploymentTenantAdmission({ adoptedDirectoryId: null, presentedDirectoryId: "" })).toBe("refuse")
  })
})
