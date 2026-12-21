<script lang="ts">
  import { onMount } from "svelte"
  import { dev } from "$app/env"
  import { page } from "$app/state"
  import { CircleHelp } from "@lucide/svelte"
  import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
  import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import ActivationTable from "#lib/components/enrollment/ActivationTable.svelte"
  import AdoptionPanel from "#lib/components/enrollment/AdoptionPanel.svelte"
  import DevicePolicyTelemetryPanel from "#lib/components/enrollment/DevicePolicyTelemetryPanel.svelte"
  import DeploymentIdentityCard from "#lib/components/enrollment/DeploymentIdentityCard.svelte"
  import CreateEnrollmentTokenDialog from "#lib/components/enrollment/CreateEnrollmentTokenDialog.svelte"
  import EnrollmentTokenSecret from "#lib/components/enrollment/EnrollmentTokenSecret.svelte"
  import EnrollmentTokenTable from "#lib/components/enrollment/EnrollmentTokenTable.svelte"
  import RevokeAllDevicesDialog from "#lib/components/enrollment/RevokeAllDevicesDialog.svelte"
  import UserKeyDrawer from "#lib/components/enrollment/UserKeyDrawer.svelte"
  import { EnrollmentApi, EnrollmentApiError } from "#lib/enrollment/enrollment-api.ts"
  import { deleteRefusalText, visibleTokens } from "#lib/enrollment/enrollment-view.ts"
  import { BROWSER_SCOPE_NOTE } from "#lib/enrollment/enrolled-device-view.ts"

  type Notice = { readonly kind: "success" | "error"; readonly text: string }
  type ActivationStatusFilter = "" | EnrollmentToken.ActivationStatus

  const DEFAULT_STATUS_FILTER: ActivationStatusFilter = "active"
  const STATUS_OPTIONS: ReadonlyArray<{ value: ActivationStatusFilter; label: string }> = [
    { value: "active", label: "Enrolled" },
    { value: "revoked", label: "Revoked" },
    { value: "unenrolled", label: "Unenrolled" },
    { value: "", label: "Any status" },
  ]
  type PendingConfirm =
    | { readonly kind: "token"; readonly token: EnrollmentToken.Info }
    | { readonly kind: "token-delete"; readonly token: EnrollmentToken.Info }
    | { readonly kind: "device"; readonly activation: EnrollmentToken.Activation }
    | { readonly kind: "selected"; readonly ids: readonly string[] }

  let identity = $state<EnrollmentToken.DeploymentIdentity | null>(null)
  let identityLoading = $state(true)
  let tokens = $state<EnrollmentToken.Info[]>([])
  let tokensLoading = $state(true)
  let showInactiveTokens = $state(false)
  let tokenList = $derived(visibleTokens(tokens, showInactiveTokens))
  let activations = $state<EnrollmentToken.Activation[]>([])
  let activationsLoading = $state(true)
  let selected = $state<string[]>([])
  let statusFilter = $state<ActivationStatusFilter>(DEFAULT_STATUS_FILTER)
  let tokenFilter = $state("")
  let tokenOptions = $derived([
    { value: "", label: "Any token" },
    ...tokens.map((token) => ({ value: token.id, label: token.label })),
  ])
  let activeFilterCount = $derived((statusFilter !== DEFAULT_STATUS_FILTER ? 1 : 0) + (tokenFilter ? 1 : 0))
  let notice = $state<Notice | null>(null)
  let showCreate = $state(false)
  let created = $state<EnrollmentToken.Created | null>(null)
  let pending = $state<PendingConfirm | null>(null)
  let confirmOpen = $state(false)
  let revokeAllOpen = $state(false)
  let revokeAllBusy = $state(false)
  let revokeAllError = $state("")
  let showHelp = $state(false)
  let adminConsoleUrl = $state("")
  let usersOfId = $state<string | null>(null)
  let usersOf = $derived(activations.find((activation) => activation.id === usersOfId) ?? null)

  let consoleUrl = $derived(created?.enrollmentLink ? consoleFromLink(created.enrollmentLink) : adminConsoleUrl)
  let confirmMessage = $derived(describePending(pending))
  let confirmVerb = $derived(pending?.kind === "token-delete" ? "Delete" : "Revoke")

  function consoleFromLink(link: string): string {
    return new URL(link).searchParams.get(EnrollmentProtocol.LINK_CONSOLE_PARAM) ?? adminConsoleUrl
  }

  function describePending(value: PendingConfirm | null): string {
    if (!value) return ""
    switch (value.kind) {
      case "token":
        return `New devices can no longer enrol with "${value.token.label}". Devices already enrolled stay enrolled.`
      case "token-delete":
        return `"${value.token.label}" is removed from this list. It never enrolled a device. The audit trail keeps its record.`
      case "device":
        return `${value.activation.reportedHostname ?? "This device"} stops receiving configuration within a minute and must be enrolled again.`
      case "selected":
        return `${value.ids.length} devices stop receiving configuration within a minute and must be enrolled again.`
    }
  }

  function show(kind: Notice["kind"], text: string): void {
    notice = { kind, text }
    setTimeout(() => {
      notice = null
    }, 5000)
  }

  function message(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback
  }

  function deleteFailure(error: unknown): string {
    const known = error instanceof EnrollmentApiError ? deleteRefusalText(error.code) : null
    return known ?? message(error, "Could not delete the token")
  }

  async function loadIdentity(): Promise<void> {
    try {
      identity = await EnrollmentApi.deploymentIdentity()
    } catch (error) {
      show("error", message(error, "Could not load the deployment ID"))
    } finally {
      identityLoading = false
    }
  }

  async function loadTokens(): Promise<void> {
    try {
      tokens = await EnrollmentApi.listTokens()
    } catch (error) {
      show("error", message(error, "Could not load enrolment tokens"))
    } finally {
      tokensLoading = false
    }
  }

  async function loadActivations(): Promise<void> {
    activationsLoading = true
    try {
      activations = await EnrollmentApi.listActivations({
        ...(tokenFilter ? { tokenId: tokenFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      })
      selected = selected.filter((id) => activations.some((activation) => activation.id === id))
    } catch (error) {
      show("error", message(error, "Could not load devices"))
    } finally {
      activationsLoading = false
    }
  }

  function ask(value: PendingConfirm): void {
    pending = value
    confirmOpen = true
  }

  async function confirmPending(): Promise<void> {
    const action = pending
    pending = null
    if (!action) return
    if (action.kind === "token-delete") {
      await deleteToken(action.token)
      return
    }
    try {
      if (action.kind === "token") {
        await EnrollmentApi.revokeToken(action.token.id)
        show("success", "Token revoked.")
      } else if (action.kind === "device") {
        await EnrollmentApi.revokeActivation(action.activation.id)
        show("success", "Device revoked.")
      } else {
        const result = await EnrollmentApi.revokeMany({ scope: "selected", activationIds: [...action.ids] })
        selected = []
        show("success", `${result.revoked} devices revoked.`)
      }
    } catch (error) {
      show("error", message(error, "Revocation failed"))
    }
    await Promise.all([loadTokens(), loadActivations()])
  }

  async function deleteToken(token: EnrollmentToken.Info): Promise<void> {
    try {
      await EnrollmentApi.deleteToken(token.id)
      if (tokenFilter === token.id) tokenFilter = ""
      show("success", "Token deleted.")
    } catch (error) {
      show("error", deleteFailure(error))
    }
    await Promise.all([loadTokens(), loadActivations()])
  }

  async function revokeAll(password: string | undefined): Promise<void> {
    revokeAllBusy = true
    revokeAllError = ""
    try {
      const result = await EnrollmentApi.revokeMany(password ? { scope: "all", password } : { scope: "all" })
      revokeAllOpen = false
      selected = []
      show("success", `${result.revoked} devices revoked.`)
      await loadActivations()
    } catch (error) {
      revokeAllError = message(error, "Revocation failed")
    } finally {
      revokeAllBusy = false
    }
  }

  function setStatusFilter(value: ActivationStatusFilter): void {
    statusFilter = value
    void loadActivations()
  }

  function setTokenFilter(value: string): void {
    tokenFilter = value
    void loadActivations()
  }

  function clearActivationFilters(): void {
    statusFilter = DEFAULT_STATUS_FILTER
    tokenFilter = ""
    void loadActivations()
  }

  function showDevices(token: EnrollmentToken.Info): void {
    tokenFilter = token.id
    statusFilter = ""
    void loadActivations()
  }

  async function onCreated(value: EnrollmentToken.Created): Promise<void> {
    created = value
    await Promise.all([loadTokens(), loadIdentity()])
  }

  onMount(() => {
    adminConsoleUrl = window.location.origin
    void loadIdentity()
    void loadTokens()
    void loadActivations()
  })
</script>

<svelte:head>
  <title>Device enrolment - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-8">
  <div class="flex items-start justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Device enrolment</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Enrol devices with tokens, see which devices are enrolled, and revoke them.
      </p>
    </div>
    <div class="flex items-center gap-3">
      {#if notice}
        <div class="{notice.kind === 'error' ? 'alert-error' : 'alert-success'} rounded-md px-3 py-1.5 text-sm" role="status">
          {notice.text}
        </div>
      {/if}
      <button class="icon-btn" onclick={() => (showHelp = true)} aria-label="Help" title="How device enrolment works">
        <CircleHelp class="h-4 w-4" />
      </button>
    </div>
  </div>

  <DeploymentIdentityCard {identity} loading={identityLoading} />

  <div class="card overflow-hidden">
    <div class="flex items-center justify-between border-b border-[var(--ellmgate-border)] px-5 py-4">
      <div>
        <h2 class="text-base font-semibold text-[var(--ellmgate-text)]">Enrolment tokens</h2>
        <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
          Shown once at creation; the console keeps only a key derived from each token.
        </p>
      </div>
      <div class="flex items-center gap-2">
        <button type="button" class="btn-ghost" onclick={() => (showInactiveTokens = !showInactiveTokens)}>
          {showInactiveTokens
            ? "Hide inactive tokens"
            : `Show inactive tokens${tokenList.hiddenCount > 0 ? ` (${tokenList.hiddenCount})` : ""}`}
        </button>
        <button class="btn-primary" onclick={() => (showCreate = true)}>Create token</button>
      </div>
    </div>
    <EnrollmentTokenTable
      tokens={tokenList.tokens}
      hiddenCount={tokenList.hiddenCount}
      loading={tokensLoading}
      onrevoke={(token) => ask({ kind: "token", token })}
      ondelete={(token) => ask({ kind: "token-delete", token })}
      onshowdevices={showDevices}
    />
  </div>

  <div class="card overflow-hidden">
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ellmgate-border)] px-5 py-4">
      <div>
        <h2 class="text-base font-semibold text-[var(--ellmgate-text)]">Enrolled devices</h2>
        <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
          Hostname and platform are reported by the device and not verified; the device key is the binding.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          class="btn-ghost-destructive text-sm"
          disabled={selected.length === 0}
          onclick={() => ask({ kind: "selected", ids: [...selected] })}
        >
          Revoke selected ({selected.length})
        </button>
        <button class="btn-ghost-destructive text-sm" onclick={() => (revokeAllOpen = true)}>Revoke every device</button>
      </div>
    </div>
    <div class="border-b border-[var(--ellmgate-border)] px-5 py-3">
      <FilterBar activeCount={activeFilterCount} onClear={clearActivationFilters}>
        {#snippet filters()}
          <FilterMenu
            label="Status"
            bind:value={() => statusFilter, setStatusFilter}
            options={STATUS_OPTIONS}
            defaultValue={DEFAULT_STATUS_FILTER}
            prefix={false}
          />
          <FilterMenu
            label="Token"
            bind:value={() => tokenFilter, setTokenFilter}
            options={tokenOptions}
            defaultValue=""
            searchable={tokens.length > 6}
          />
        {/snippet}
      </FilterBar>
    </div>
    <ActivationTable
      {activations}
      loading={activationsLoading}
      bind:selected
      onrevoke={(activation) => ask({ kind: "device", activation })}
      onusers={(activation) => (usersOfId = activation.id)}
    />
  </div>

  <AdoptionPanel />

  <DevicePolicyTelemetryPanel />
</div>

<CreateEnrollmentTokenDialog bind:open={showCreate} oncreated={onCreated} />
<EnrollmentTokenSecret
  bind:created
  {consoleUrl}
  fingerprint={identity?.deploymentFingerprint ?? null}
  development={dev}
/>
<ConfirmDialog
  bind:open={confirmOpen}
  title={confirmVerb}
  message={confirmMessage}
  confirmLabel={confirmVerb}
  onconfirm={confirmPending}
  oncancel={() => (pending = null)}
/>
<RevokeAllDevicesDialog bind:open={revokeAllOpen} busy={revokeAllBusy} errorMessage={revokeAllError} onconfirm={revokeAll} />
<UserKeyDrawer activation={usersOf} onclose={() => (usersOfId = null)} onchanged={loadActivations} />

<Sheet bind:open={showHelp} title="Device enrolment" width="2xl">
  {#snippet content()}
    <div class="space-y-6 px-6 py-5 text-sm text-[var(--ellmgate-text)]">
      <p>
        Enrolment binds a device to this deployment. The device proves it holds a token without sending the token,
        generates its own device key, and pins this console's signing key. Enrolment works on Community Edition with or
        without single sign-on.
      </p>
      <div>
        <h3 class="mb-3 font-semibold">Tokens</h3>
        <ul class="list-inside list-disc space-y-1.5 text-[var(--ellmgate-text-secondary)]">
          <li>Single-device tokens enrol one device and expire after ten minutes.</li>
          <li>Bulk tokens enrol up to a set number of devices, at most a set number per hour, for at most 90 days.</li>
          <li>The console records an alert when a bulk token reaches 80% of its devices.</li>
          <li>Revoking a token stops new enrolments. Devices already enrolled stay enrolled until you revoke them.</li>
          <li>A token that is no longer active and never enrolled a device can be deleted. A token that enrolled devices is kept as their record.</li>
        </ul>
      </div>
      <div>
        <h3 class="mb-3 font-semibold">Clients</h3>
        <ul class="list-inside list-disc space-y-1.5 text-[var(--ellmgate-text-secondary)]">
          <li>
            Enrolling or unenrolling a device needs administrator rights on it. The Desktop app and VS Code only show
            the enrolment status and refuse enrolment links.
          </li>
          <li>
            An administrator enrols the device with the TUI from an elevated shell; it reads the token from a prompt that
            hides it. The token dialog gives the exact command for Linux,
            Windows (PowerShell) and macOS; ellmgate-tui is on the PATH only on Linux.
          </li>
          <li>Every client shows the deployment fingerprint before it saves anything. One enrolment covers all three for that user.</li>
          <li>
            Bulk tokens are only for MDM: installers redeem them as SYSTEM or root with ellmgate-engine enroll --machine
            --token-file. To enrol one person's device, create a single-device token.
          </li>
          <li>The WebUI does not enrol. {BROWSER_SCOPE_NOTE}</li>
          <li>
            Development builds can point at this console with ELLMGATE_ADMIN_CONSOLE_URL without enrolling. Installed builds
            ignore this variable. Never copy server secrets onto a device; agents need no signing secret.
          </li>
        </ul>
      </div>
      <div>
        <h3 class="mb-3 font-semibold">Revocation</h3>
        <ul class="list-inside list-disc space-y-1.5 text-[var(--ellmgate-text-secondary)]">
          <li>A revoked device is refused at sign-in, configuration refresh and heartbeat, with a signed notice.</li>
          <li>The gateway learns about revocations within 60 seconds.</li>
          <li>Revoking every device needs the owner to confirm with a password or a fresh single sign-on.</li>
        </ul>
      </div>
      <div>
        <h3 class="mb-3 font-semibold">Users on machine-enrolled devices</h3>
        <ul class="list-inside list-disc space-y-1.5 text-[var(--ellmgate-text-secondary)]">
          <li>Each user who signs in on a machine-enrolled device registers their own device key.</li>
          <li>
            Machine-attested keys were co-signed by the machine attestation key. Asserted keys only name the device and
            are not proof of an enrolled device.
          </li>
          <li>Revoking a user on a device blocks them there until you allow them again. Revoking the device revokes every user on it.</li>
          <li>Suspending or deleting a user revokes their keys on every device. They register again when access returns.</li>
        </ul>
      </div>
      <div>
        <h3 class="mb-3 font-semibold">Retention</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          The address a device enrolled from is cleared after 90 days. Revoked and unenrolled devices are removed from
          this list 90 days later. The audit trail keeps every enrolment, unenrolment and revocation.
        </p>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex justify-end px-6 py-4"><button class="btn-primary" onclick={() => (showHelp = false)}>Got it</button></div>
  {/snippet}
</Sheet>
