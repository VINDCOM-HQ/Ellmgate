<script lang="ts">
  import { onMount } from "svelte"
  import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import DisableEnrolledDeviceDialog from "#lib/components/enrollment/DisableEnrolledDeviceDialog.svelte"
  import { EnrollmentApi, EnrollmentApiError } from "#lib/enrollment/enrollment-api.ts"
  import {
    ATTESTATION_WINDOW_MAX_HOURS,
    ATTESTATION_WINDOW_MIN_HOURS,
    attestationWindowChange,
    BROWSER_SCOPE_NOTE,
    canSelectMode,
    gatewayBadge,
    MODE_OPTIONS,
    modeBadge,
    needsOwnerStepUp,
    readinessSummary,
    settingsErrorMessage,
    webuiWarning,
    wouldRefuseSummary,
  } from "#lib/enrollment/enrolled-device-view.ts"
  import { addToast } from "#lib/stores/toast.svelte.ts"

  type Mode = EnrollmentUserKeyAdmin.EnrolledDeviceMode

  const TOASTS: Record<Mode, string> = {
    off: "Require enrolled device is off.",
    report: "Require enrolled device reports who would be refused.",
    enforce: "Require enrolled device is enforced.",
  }

  let settings = $state<EnrollmentUserKeyAdmin.Settings | null>(null)
  let readiness = $state<EnrollmentUserKeyAdmin.Readiness | null>(null)
  let loadError = $state("")
  let busy = $state(false)
  let confirmEnforce = $state(false)
  let stepUpOpen = $state(false)
  let stepUpTarget = $state<"off" | "report" | "widen">("off")
  let stepUpError = $state("")
  let windowDraft = $state<number | null>(null)
  let windowError = $state("")
  let pendingWindowHours = $state<number | null>(null)

  const mode = $derived<Mode>(settings?.requireEnrolledDeviceMode ?? "off")
  const summary = $derived(readiness ? readinessSummary(readiness) : null)
  const badge = $derived(readiness ? gatewayBadge(readiness.gateway) : null)
  const status = $derived(modeBadge(mode))
  const wouldRefuse = $derived(readiness ? wouldRefuseSummary(readiness.wouldRefuse) : null)
  const webuiNotice = $derived(settings ? webuiWarning(settings.enterpriseWebui) : null)

  function selectable(target: Mode): boolean {
    return readiness ? canSelectMode(mode, target, readiness.gateway) : false
  }

  function errorCode(error: unknown): string | undefined {
    return error instanceof EnrollmentApiError ? error.code : undefined
  }

  async function load(): Promise<void> {
    loadError = ""
    try {
      const [loadedSettings, loadedReadiness] = await Promise.all([
        EnrollmentApi.userKeySettings(),
        EnrollmentApi.enrolledDeviceReadiness(),
      ])
      settings = loadedSettings
      readiness = loadedReadiness
    } catch {
      loadError = "The enrolled device settings could not be loaded."
    }
  }

  async function apply(target: Mode): Promise<void> {
    busy = true
    try {
      settings = await EnrollmentApi.updateUserKeySettings({ requireEnrolledDeviceMode: target })
      addToast(TOASTS[target])
    } catch (error) {
      addToast(settingsErrorMessage(errorCode(error)), "error")
    } finally {
      busy = false
      await load()
    }
  }

  function stepUpUpdate(password: string | undefined): EnrollmentUserKeyAdmin.SettingsUpdate {
    const confirmation = password ? { password } : {}
    if (stepUpTarget !== "widen") return { requireEnrolledDeviceMode: stepUpTarget, ...confirmation }
    return { attestationMaxAgeHours: pendingWindowHours ?? undefined, ...confirmation }
  }

  function stepUpToast(): string {
    return stepUpTarget === "widen" ? windowToast(pendingWindowHours) : TOASTS[stepUpTarget]
  }

  function windowToast(hours: number | null): string {
    return `Attestation window set to ${hours ?? settings?.attestationMaxAgeHours ?? ""} hours.`
  }

  async function relax(password: string | undefined): Promise<void> {
    busy = true
    stepUpError = ""
    try {
      settings = await EnrollmentApi.updateUserKeySettings(stepUpUpdate(password))
      stepUpOpen = false
      addToast(stepUpToast())
      pendingWindowHours = null
      windowDraft = null
    } catch (error) {
      stepUpError = settingsErrorMessage(errorCode(error))
    } finally {
      busy = false
    }
  }

  async function saveWindow(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (!settings || busy) return
    const change = attestationWindowChange(settings.attestationMaxAgeHours, windowDraft === null ? "" : String(windowDraft))
    windowError = change.kind === "invalid" ? change.message : ""
    if (change.kind === "invalid" || change.kind === "unchanged") return
    if (change.kind === "widen") {
      pendingWindowHours = change.hours
      stepUpTarget = "widen"
      stepUpError = ""
      stepUpOpen = true
      return
    }
    busy = true
    try {
      settings = await EnrollmentApi.updateUserKeySettings({ attestationMaxAgeHours: change.hours })
      addToast(windowToast(change.hours))
      windowDraft = null
    } catch (error) {
      addToast(settingsErrorMessage(errorCode(error)), "error")
    } finally {
      busy = false
    }
  }

  function choose(event: MouseEvent, target: Mode): void {
    event.preventDefault()
    if (busy || !selectable(target)) return
    if (target === "enforce") {
      confirmEnforce = true
    } else if (needsOwnerStepUp(mode, target)) {
      stepUpTarget = target
      stepUpError = ""
      stepUpOpen = true
    } else {
      void apply(target)
    }
  }

  onMount(load)
</script>

<div class="card space-y-5 p-6" data-testid="enrolled-device-card">
  <div>
    <div class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">
      Require enrolled device
    </div>
    <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
      When enforced, agents are admitted only from machine-attested devices with a recent attestation or from devices
      enrolled with a single-device token, at the console and at the gateway. Report only admits every device and
      records who would be refused.
    </p>
  </div>

  {#if loadError}
    <div class="alert-error rounded-lg px-3 py-2 text-sm" role="alert">{loadError}</div>
  {:else if !settings || !readiness || !summary || !badge}
    <PanelSkeleton />
  {:else}
    <div class="flex flex-wrap items-center gap-3">
      <span class="text-sm font-medium text-[var(--ellmgate-text)]">Status</span>
      <span class={status.className} data-testid="mode-status">{status.label}</span>
      <span class={badge.className} data-testid="gateway-state">{badge.label}</span>
    </div>

    <fieldset class="space-y-2" data-testid="mode-selector">
      <legend class="mb-1 text-sm font-medium text-[var(--ellmgate-text)]">Mode</legend>
      {#each MODE_OPTIONS as option (option.mode)}
        <div class="flex items-start gap-3">
          <input
            id={`enrolled-device-mode-${option.mode}`}
            type="radio"
            name="enrolled-device-mode"
            value={option.mode}
            class="mt-1"
            checked={option.mode === mode}
            disabled={option.mode !== mode && (busy || !selectable(option.mode))}
            aria-describedby={`enrolled-device-mode-${option.mode}-hint`}
            onclick={(event) => choose(event, option.mode)}
          />
          <div>
            <label for={`enrolled-device-mode-${option.mode}`} class="text-sm font-medium text-[var(--ellmgate-text)]">
              {option.label}
            </label>
            <p id={`enrolled-device-mode-${option.mode}-hint`} class="text-xs text-[var(--ellmgate-text-secondary)]">
              {option.hint}
            </p>
          </div>
        </div>
      {/each}
    </fieldset>

    {#if webuiNotice}
      <div class="alert-warning rounded-lg px-3 py-2 text-sm" role="status" data-testid="webui-warning">{webuiNotice}</div>
    {/if}

    {#if (mode !== "enforce" && !selectable("enforce")) || (mode !== "report" && !selectable("report"))}
      <p class="text-xs text-[var(--ellmgate-text-secondary)]" data-testid="mode-unavailable">
        A gateway must have polled the revocation feed in the last five minutes, and every gateway seen in the last ten
        minutes must support the mode, before report or enforce can be selected.
      </p>
    {/if}

    {#if mode === "report" && wouldRefuse}
      <div data-testid="would-refuse">
        <div class="mb-1 text-sm font-medium text-[var(--ellmgate-text)]">Would have been refused</div>
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">{wouldRefuse.headline}</p>
        {#if wouldRefuse.reasons.length > 0}
          <dl class="mt-2 grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
            {#each wouldRefuse.reasons as reason (reason.label)}
              <div>
                <dt class="text-xs text-[var(--ellmgate-text-secondary)]">{reason.label}</dt>
                <dd class="font-mono tabular-nums">{reason.users}</dd>
              </div>
            {/each}
          </dl>
        {/if}
        <p class="mt-2 text-xs text-[var(--ellmgate-text-secondary)]">
          Gateway requests that would be refused are counted in the gateway metrics
          (<code>gateway_enrolled_device_refused_total</code> with <code>mode="report"</code>).
        </p>
      </div>
    {/if}

    <div>
      <div class="mb-2 text-sm font-medium text-[var(--ellmgate-text)]">
        Users seen in the last {readiness.windowDays} days
      </div>
      <dl class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5" data-testid="readiness-counts">
        <div><dt class="text-xs text-[var(--ellmgate-text-secondary)]">Attested</dt><dd class="font-mono tabular-nums">{readiness.counts.attestedFresh}</dd></div>
        <div><dt class="text-xs text-[var(--ellmgate-text-secondary)]">Enrolled device</dt><dd class="font-mono tabular-nums">{readiness.counts.userEnrollment}</dd></div>
        <div><dt class="text-xs text-[var(--ellmgate-text-secondary)]">Attestation stale</dt><dd class="font-mono tabular-nums">{readiness.counts.attestedStale}</dd></div>
        <div><dt class="text-xs text-[var(--ellmgate-text-secondary)]">Asserted</dt><dd class="font-mono tabular-nums">{readiness.counts.asserted}</dd></div>
        <div><dt class="text-xs text-[var(--ellmgate-text-secondary)]">No device proof</dt><dd class="font-mono tabular-nums">{readiness.counts.proofLess}</dd></div>
      </dl>
      <p class="mt-2 text-xs text-[var(--ellmgate-text-secondary)]">
        {summary.admitted} of {summary.total} would be admitted; {summary.lockedOut} would be refused on at least one of
        their devices until it is attested or enrolled.
      </p>
      <div class="mt-2 flex flex-wrap gap-2">
        <a href="/device-enrollment#adoption" class="btn-ghost inline-flex text-sm" data-testid="adoption-link">
          See fleet adoption by device
        </a>
      </div>
    </div>

    {#if readiness.gateway.pollers && readiness.gateway.pollers.length > 0}
      <div>
        <div class="mb-1 text-sm font-medium text-[var(--ellmgate-text)]">Gateways seen in the last ten minutes</div>
        <ul class="space-y-1 text-xs" data-testid="gateway-pollers">
          {#each readiness.gateway.pollers as poller (poller.replica)}
            <li class="flex items-center gap-2">
              <span class="font-mono text-[var(--ellmgate-text-secondary)]">{poller.replica}</span>
              <span class={poller.deviceEnforcement ? "badge badge-green" : "badge badge-amber"}>
                {poller.deviceEnforcement ? "Enforces device checks" : "Needs an update"}
              </span>
              {#if poller.deviceEnforcement && !poller.reportMode}
                <span class="badge badge-amber">Update for report mode</span>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    <div>
      <div class="mb-1 text-sm font-medium text-[var(--ellmgate-text)]">Exempt browser clients</div>
      <p class="mb-2 text-xs text-[var(--ellmgate-text-secondary)]">
        These first-party browser clients have no device keys and stay admitted. Integration keys and service tokens
        are never subject to the requirement.
      </p>
      <p class="mb-2 text-xs text-[var(--ellmgate-text-secondary)]" data-testid="browser-scope">{BROWSER_SCOPE_NOTE}</p>
      <ul class="flex flex-wrap gap-2" data-testid="exempt-clients">
        {#each settings.exemptBrowserClients as client (`${client.issuer}:${client.clientId}`)}
          <li class="badge badge-gray font-mono">
            {client.clientId} ({client.issuer === "local" ? "console sign-in" : "enterprise SSO"})
          </li>
        {/each}
      </ul>
    </div>

    <form class="space-y-2" data-testid="attestation-window" onsubmit={saveWindow}>
      <label for="attestation-window-hours" class="block text-sm font-medium text-[var(--ellmgate-text)]">
        Attestation window
      </label>
      <p id="attestation-window-hint" class="text-xs text-[var(--ellmgate-text-secondary)]">
        How recent a device's machine attestation must be to count as attested, from {ATTESTATION_WINDOW_MIN_HOURS} to
        {ATTESTATION_WINDOW_MAX_HOURS} hours. Currently {settings.attestationMaxAgeHours} hours. Widening it needs the
        owner's confirmation.
      </p>
      <div class="flex items-center gap-2">
        <input
          id="attestation-window-hours"
          type="number"
          inputmode="numeric"
          step="1"
          min={ATTESTATION_WINDOW_MIN_HOURS}
          max={ATTESTATION_WINDOW_MAX_HOURS}
          class="input-field w-28"
          placeholder={String(settings.attestationMaxAgeHours)}
          aria-describedby="attestation-window-hint"
          aria-invalid={windowError ? "true" : undefined}
          data-testid="attestation-window-input"
          bind:value={windowDraft}
        />
        <span class="text-sm text-[var(--ellmgate-text-secondary)]">hours</span>
        <button type="submit" class="btn-secondary text-sm" disabled={busy} data-testid="attestation-window-save">
          Save
        </button>
      </div>
      {#if windowError}
        <p class="text-xs text-[var(--ellmgate-error)]" role="alert" data-testid="attestation-window-error">
          {windowError}
        </p>
      {/if}
    </form>
  {/if}
</div>

<ConfirmDialog
  bind:open={confirmEnforce}
  title="Enforce Require enrolled device"
  message={summary
    ? `${summary.lockedOut} of ${summary.total} recently active users would be refused on at least one device until it is attested or enrolled.`
    : "Users without an enrolled device will be refused."}
  confirmLabel="Enforce"
  variant="neutral"
  onconfirm={() => apply("enforce")}
/>

<DisableEnrolledDeviceDialog
  bind:open={stepUpOpen}
  target={stepUpTarget}
  {busy}
  errorMessage={stepUpError}
  onconfirm={relax}
/>
