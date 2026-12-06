import { test, expect, type Browser, type Locator, type Page } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"
import {
  ADA,
  ATTESTABLE_HOST,
  ATTESTED_HOST,
  CLONE_HOST,
  DEFAULT_CAP,
  GRACE,
  REFUSED_USER,
  initialFleet,
  mockFleet,
  type FleetState,
} from "./helpers/enrollment-fleet"

type Opened = { readonly page: Page; readonly state: FleetState; readonly close: () => Promise<void> }

async function openDeviceEnrollment(browser: Browser): Promise<Opened> {
  const context = await browser.newContext()
  await applyAdminSession(context)
  const page = await context.newPage()
  const state = initialFleet()
  await mockFleet(page, state)
  await page.goto("/device-enrollment", { waitUntil: "domcontentloaded" })
  await expect(page.getByRole("heading", { name: "Device enrolment" })).toBeVisible()
  return { page, state, close: () => context.close() }
}

function deviceRow(page: Page, host: string): Locator {
  return page.getByRole("row").filter({ has: page.getByRole("button", { name: `Show the users of ${host}` }) })
}

async function openDrawer(page: Page, host: string): Promise<Locator> {
  await page.getByRole("button", { name: `Show the users of ${host}` }).click()
  const drawer = page.getByRole("dialog", { name: `Users on ${host}` })
  await expect(drawer).toBeVisible()
  return drawer
}

function keyRow(drawer: Locator, name: string, status: string): Locator {
  return drawer.getByRole("row").filter({ hasText: name }).filter({ hasText: status })
}

test.describe("Fleet user keys", () => {
  test.beforeEach(() => {
    expect(hasAdminSession(), "global setup must mint an admin session so no spec is skipped").toBe(true)
  })

  test("unauthenticated device enrolment redirects to login", async ({ browser }) => {
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto("/device-enrollment")
    await expect(page).toHaveURL(/\/login/)
    await context.close()
  })

  test("the fleet table flags the possible clone and the device at its user limit", async ({ browser }) => {
    const { page, close } = await openDeviceEnrollment(browser)
    const clone = deviceRow(page, CLONE_HOST)
    const badge = clone.getByTestId("possible-clone")
    await expect(badge).toHaveText("Possible clone")
    await expect(badge).toHaveAttribute("title", /two or more hostnames .* nothing was revoked/)
    await expect(clone).toContainText("At limit")
    await expect(clone).toContainText("Software (reported)")
    const attested = deviceRow(page, ATTESTED_HOST)
    await expect(attested.getByTestId("possible-clone")).toHaveCount(0)
    await expect(attested).not.toContainText("At limit")
    await expect(attested).toContainText("TPM (reported)")
    await close()
  })

  test("the fleet drawer lists each user's key with tier, attestation and status", async ({ browser }) => {
    const { page, close } = await openDeviceEnrollment(browser)
    const drawer = await openDrawer(page, ATTESTED_HOST)
    await expect(drawer).toContainText("Active user keys")
    await expect(drawer).toContainText(`2 of ${DEFAULT_CAP}`)
    await expect(keyRow(drawer, ADA, "Active")).toContainText("Machine-attested")
    await expect(keyRow(drawer, ADA, "Active")).toContainText("2 h ago")
    await expect(keyRow(drawer, GRACE, "Active")).toContainText("Asserted")
    await expect(keyRow(drawer, GRACE, "Active")).toContainText("Not attested")
    await expect(keyRow(drawer, GRACE, "Revoked (machine at its user limit)")).toHaveCount(1)
    await expect(drawer.getByRole("button", { name: `Revoke ${GRACE} on this device` })).toHaveCount(1)
    await close()
    const cloneView = await openDeviceEnrollment(browser)
    const cloneDrawer = await openDrawer(cloneView.page, CLONE_HOST)
    await expect(keyRow(cloneDrawer, ADA, "Active")).toContainText("30 h ago (stale)")
    await cloneView.close()
  })

  test("revoke with a block, then allow the user again", async ({ browser }) => {
    const { page, state, close } = await openDeviceEnrollment(browser)
    const drawer = await openDrawer(page, ATTESTED_HOST)
    await drawer.getByRole("button", { name: `Revoke ${ADA} on this device` }).click()
    const confirm = page.getByRole("dialog", { name: "Revoke this user on this device" })
    await expect(confirm).toContainText(`${ADA} loses access on this device only`)
    await expect(confirm.getByRole("checkbox")).toBeChecked()
    await confirm.getByRole("button", { name: "Revoke", exact: true }).click()
    await expect(keyRow(drawer, ADA, "Revoked (by an administrator)")).toHaveCount(1)
    const blocked = drawer
      .getByRole("region", { name: "Blocked on this device" })
      .or(drawer.locator("section", { hasText: "Blocked on this device" }))
    await expect(blocked).toContainText(ADA)
    await expect(deviceRow(page, ATTESTED_HOST)).toContainText(`1 of ${DEFAULT_CAP}`)
    expect(state.requests).toContainEqual({
      method: "POST",
      path: "/user-keys/5e6f7a8b-9c0d-4e1f-8a3b-4c5d6e7f8a9b/revocation",
      body: { block: true },
    })

    await drawer.getByRole("button", { name: `Allow ${ADA} again on this device` }).click()
    await expect(drawer.getByText("Blocked on this device")).toHaveCount(0)
    expect(state.requests.at(-1)).toMatchObject({
      method: "DELETE",
      path: "/activations/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/user-key-blocks/3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f",
    })
    await close()
  })

  test("revoke without a block leaves the user free to register again", async ({ browser }) => {
    const { page, state, close } = await openDeviceEnrollment(browser)
    const drawer = await openDrawer(page, ATTESTED_HOST)
    await drawer.getByRole("button", { name: `Revoke ${GRACE} on this device` }).click()
    const confirm = page.getByRole("dialog", { name: "Revoke this user on this device" })
    await confirm.getByRole("checkbox").uncheck()
    await confirm.getByRole("button", { name: "Revoke", exact: true }).click()
    await expect(keyRow(drawer, GRACE, "Revoked (by an administrator)")).toHaveCount(1)
    await expect(drawer.getByText("Blocked on this device")).toHaveCount(0)
    expect(state.requests).toContainEqual({
      method: "POST",
      path: "/user-keys/6f7a8b9c-0d1e-4f2a-9b4c-5d6e7f8a9b0c/revocation",
      body: { block: false },
    })
    await close()
  })

  test("the user limit override is validated, saved and cleared back to the default", async ({ browser }) => {
    const { page, state, close } = await openDeviceEnrollment(browser)
    const drawer = await openDrawer(page, CLONE_HOST)
    const limit = drawer.getByLabel("User limit")
    await expect(limit).toHaveValue("2")
    await limit.fill("0")
    await drawer.getByRole("button", { name: "Save" }).click()
    await expect(drawer.getByRole("alert")).toContainText("Enter a whole number from 1 to 1000")
    expect(state.requests).toHaveLength(0)

    await limit.fill("40")
    await drawer.getByRole("button", { name: "Save" }).click()
    await expect(deviceRow(page, CLONE_HOST)).toContainText("2 of 40")
    await expect(deviceRow(page, CLONE_HOST)).not.toContainText("At limit")
    expect(state.requests.at(-1)).toEqual({
      method: "PATCH",
      path: "/activations/2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e/user-key-cap",
      body: { cap: 40 },
    })

    await limit.fill("")
    await drawer.getByRole("button", { name: "Save" }).click()
    await expect(deviceRow(page, CLONE_HOST)).toContainText(`2 of ${DEFAULT_CAP}`)
    expect(state.requests.at(-1)).toEqual({
      method: "PATCH",
      path: "/activations/2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e/user-key-cap",
      body: { cap: null },
    })
    await close()
  })

  test("the adoption panel reports the attested share and drills into devices and refused users", async ({
    browser,
  }) => {
    const { page, close } = await openDeviceEnrollment(browser)
    const panel = page.getByTestId("adoption-panel")
    await expect(panel.getByTestId("adoption-headline")).toHaveText("50% of 4 active devices are machine-attested.")
    const states = panel.getByTestId("adoption-states")
    await expect(states.getByRole("row").filter({ hasText: "Attested, TPM (reported)" })).toContainText("25%")
    const attestable = states.getByRole("row").filter({ hasText: "Windows, not attested" })
    await expect(attestable).toContainText("attest --machine")
    await expect(
      states
        .getByRole("row")
        .filter({ hasText: /Single-device enrolment/ })
        .getByRole("button", { name: "Show devices" }),
    ).toBeDisabled()
    await attestable.getByRole("button", { name: "Show devices" }).click()
    await expect(panel.getByTestId("adoption-devices")).toContainText(ATTESTABLE_HOST)
    await expect(panel.getByTestId("adoption-user-keys")).toContainText("Machine-attested")
    await expect(panel).toContainText("5 active user keys; 60% would be admitted with the 24-hour attestation window.")
    await expect(panel.getByTestId("adoption-versions")).toContainText("1.2.0: 2 (100%)")
    await panel.getByRole("button", { name: "Show users who would be refused" }).click()
    const refused = panel.getByTestId("adoption-refused")
    await expect(refused).toContainText(REFUSED_USER)
    await expect(refused).toContainText("Attested: 1, Asserted: 2")
    await close()
  })
})
