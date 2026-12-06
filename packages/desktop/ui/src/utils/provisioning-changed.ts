export const PROVISIONING_CHANGED_EVENT = "ellmgate:provisioning-changed"

export function announceProvisioningChanged(): void {
  window.dispatchEvent(new CustomEvent(PROVISIONING_CHANGED_EVENT))
}
