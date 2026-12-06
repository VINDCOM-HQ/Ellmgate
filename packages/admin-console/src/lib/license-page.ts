export const LICENSE_ACTIVATION_SECTION_ID = "license-activation"

export const LICENSE_ACTIVATION_HREF = `/license#${LICENSE_ACTIVATION_SECTION_ID}`

export function hasEnterpriseLicenseKeyInput(licenseKey: string): boolean {
  return licenseKey.trim().length > 0
}

export function scrollToLicenseActivationSection(): void {
  if (typeof document === "undefined") return
  const target = document.getElementById(LICENSE_ACTIVATION_SECTION_ID)
  if (!target) return
  target.scrollIntoView({ behavior: "smooth", block: "start" })
}
