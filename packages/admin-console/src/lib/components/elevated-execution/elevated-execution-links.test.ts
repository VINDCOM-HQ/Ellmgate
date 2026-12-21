import { describe, expect, it } from "bun:test"
import { defaultForm, type Targets } from "./elevated-execution-view"
import {
  ELEVATED_SHORTCUT_LABEL,
  PRESELECT_DEVICE_PARAM,
  PRESELECT_PERSON_PARAM,
  elevatedShortcutHref,
  hasPreselection,
  preselectedForm,
  withoutPreselection,
} from "./elevated-execution-links"

const USER = "b1000000-0000-4000-8000-000000000001"
const OTHER_USER = "b1000000-0000-4000-8000-000000000002"
const DEVICE = "d1000000-0000-4000-8000-000000000001"
const OTHER_DEVICE = "d1000000-0000-4000-8000-000000000002"
const MANAGER = { manage_security: true }
const VIEWER = { view_configuration: true }

const TARGETS: Targets = {
  users: [{ id: USER, displayName: "Avery Admin", email: "avery@corp.example" }],
  roles: [],
  devices: [
    {
      id: DEVICE,
      hostname: "build-01",
      platform: "linux",
      makProtection: "tpm",
      tokenId: "e1000000-0000-4000-8000-000000000001",
      scope: "machine",
      lastHeartbeatAt: null,
    },
  ],
  groups: [],
}

const enrolled = { agentType: "tui", enrollmentActivationId: DEVICE, userId: USER }

describe("elevatedShortcutHref", () => {
  it("links to the elevated execution page with the device and person of the row", () => {
    const href = elevatedShortcutHref(enrolled, MANAGER)
    expect(href).toBe(`/elevated-execution/new?${PRESELECT_DEVICE_PARAM}=${DEVICE}&${PRESELECT_PERSON_PARAM}=${USER}`)
  })

  it("names the shortcut as a menu action that opens a form", () => {
    expect(ELEVATED_SHORTCUT_LABEL).toBe("Allow elevated execution…")
  })

  it("is hidden from people without Manage security", () => {
    expect(elevatedShortcutHref(enrolled, VIEWER)).toBeNull()
    expect(elevatedShortcutHref(enrolled, undefined)).toBeNull()
    expect(elevatedShortcutHref(enrolled, { manage_security: false })).toBeNull()
  })

  it("is hidden for a registration without an enrolled device", () => {
    expect(elevatedShortcutHref({ ...enrolled, enrollmentActivationId: null }, MANAGER)).toBeNull()
    expect(elevatedShortcutHref({ ...enrolled, enrollmentActivationId: "not-a-uuid" }, MANAGER)).toBeNull()
  })

  it("is hidden for integrations, which run no engine", () => {
    expect(elevatedShortcutHref({ ...enrolled, agentType: "integration" }, MANAGER)).toBeNull()
  })

  it("leaves the person out when the row has no valid user id", () => {
    expect(elevatedShortcutHref({ ...enrolled, userId: "" }, MANAGER)).toBe(
      `/elevated-execution/new?${PRESELECT_DEVICE_PARAM}=${DEVICE}`,
    )
  })
})

describe("preselectedForm", () => {
  const params = (query: string) => new URLSearchParams(query)

  it("opens a new entry for that device and person with Allow with approval", () => {
    const form = preselectedForm(params(`device=${DEVICE}&person=${USER}`), TARGETS)
    expect(form).toEqual({
      ...defaultForm(),
      mode: "approve",
      userIds: [USER],
      activationIds: [DEVICE],
    })
  })

  it("accepts upper-case ids and stores them lower-cased", () => {
    const form = preselectedForm(params(`device=${DEVICE.toUpperCase()}&person=${USER.toUpperCase()}`), TARGETS)
    expect(form?.activationIds).toEqual([DEVICE])
    expect(form?.userIds).toEqual([USER])
  })

  it("keeps the device and leaves people empty when the person is unknown or invalid", () => {
    expect(preselectedForm(params(`device=${DEVICE}&person=${OTHER_USER}`), TARGETS)?.userIds).toEqual([])
    expect(preselectedForm(params(`device=${DEVICE}&person=x`), TARGETS)?.userIds).toEqual([])
    expect(preselectedForm(params(`device=${DEVICE}`), TARGETS)?.userIds).toEqual([])
  })

  it("ignores a device that is not a uuid or not an active enrolled device", () => {
    expect(preselectedForm(params("device=../agents"), TARGETS)).toBeNull()
    expect(preselectedForm(params(`device=${OTHER_DEVICE}&person=${USER}`), TARGETS)).toBeNull()
    expect(preselectedForm(params(""), TARGETS)).toBeNull()
  })

  it("ignores a repeated device parameter", () => {
    expect(preselectedForm(params(`device=${DEVICE}&device=${OTHER_DEVICE}`), TARGETS)).toBeNull()
  })
})

describe("withoutPreselection", () => {
  it("drops only the preselection parameters", () => {
    const href = `https://console.example/elevated-execution?device=${DEVICE}&person=${USER}&tab=x`
    expect(withoutPreselection(href).toString()).toBe("https://console.example/elevated-execution?tab=x")
  })

  it("notices either preselection parameter", () => {
    expect(hasPreselection(new URLSearchParams(`device=${DEVICE}`))).toBe(true)
    expect(hasPreselection(new URLSearchParams(`person=${USER}`))).toBe(true)
    expect(hasPreselection(new URLSearchParams("tab=x"))).toBe(false)
  })
})
