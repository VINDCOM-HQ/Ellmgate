<script lang="ts">
  import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
  import { EnrollmentApi } from "#lib/enrollment/enrollment-api.ts"

  let {
    open = $bindable(false),
    oncreated,
  }: {
    open?: boolean
    oncreated: (created: EnrollmentToken.Created) => void
  } = $props()

  const EXPIRY_OPTIONS = [
    { hours: 24, label: "1 day" },
    { hours: 168, label: "7 days" },
    { hours: 720, label: "30 days" },
    { hours: EnrollmentToken.BULK_MAX_EXPIRY_HOURS, label: "90 days (maximum)" },
  ]

  let tokenClass = $state<"link" | "bulk">("link")
  let label = $state("")
  let maxActivations = $state(100)
  let expiresInHours = $state(168)
  let hourlyCap = $state(50)
  let requireMak = $state(false)
  let submitting = $state(false)
  let errorMessage = $state("")

  function reset(): void {
    tokenClass = "link"
    label = ""
    maxActivations = 100
    expiresInHours = 168
    hourlyCap = 50
    requireMak = false
    errorMessage = ""
  }

  function close(): void {
    open = false
    reset()
  }

  function request(): EnrollmentToken.Create | null {
    const candidate =
      tokenClass === "link"
        ? { tokenClass, label }
        : {
            tokenClass,
            label,
            maxActivations,
            expiresInHours,
            hourlyCap,
            makRequirement: requireMak ? ("required" as const) : ("optional" as const),
          }
    const parsed = EnrollmentToken.Create.safeParse(candidate)
    return parsed.success ? parsed.data : null
  }

  async function submit(): Promise<void> {
    const body = request()
    if (!body) {
      errorMessage = "Check the label and limits. Bulk tokens need an expiry of at most 90 days and an hourly cap."
      return
    }
    submitting = true
    errorMessage = ""
    try {
      const created = await EnrollmentApi.createToken(body)
      oncreated(created)
      close()
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "Could not create the token"
    } finally {
      submitting = false
    }
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") close()
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
    role="dialog"
    aria-modal="true"
    aria-labelledby="create-enrolment-token-title"
    tabindex="-1"
    onkeydown={handleKeydown}
  >
    <form
      class="card w-full max-w-lg"
      onsubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div class="border-b border-[var(--ellmgate-border)] px-6 py-4">
        <h3 id="create-enrolment-token-title" class="text-lg font-semibold text-[var(--ellmgate-text)]">
          Create enrolment token
        </h3>
      </div>

      <div class="space-y-4 px-6 py-5">
        <fieldset class="space-y-2">
          <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Token type</legend>
          <label class="flex items-start gap-2 text-sm text-[var(--ellmgate-text)]">
            <input type="radio" name="token-class" value="link" bind:group={tokenClass} />
            <span>
              Single device
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]">
                Enrols one device and expires after {EnrollmentToken.LINK_TTL_MINUTES} minutes.
              </span>
            </span>
          </label>
          <label class="flex items-start gap-2 text-sm text-[var(--ellmgate-text)]">
            <input type="radio" name="token-class" value="bulk" bind:group={tokenClass} />
            <span>
              Bulk (MDM rollout)
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]">
                Only for MDM machine enrolment: installers enrol many machines up to a limit, with an hourly cap and
                an expiry of at most 90 days. Do not give it to device owners; use Single device for one person's
                device.
              </span>
            </span>
          </label>
        </fieldset>

        <div>
          <label for="token-label" class="mb-1 block text-sm font-medium text-[var(--ellmgate-text)]">Label</label>
          <input
            id="token-label"
            class="input-field w-full"
            maxlength="255"
            bind:value={label}
            placeholder="e.g. Laptop for Sam, or MDM wave 1"
          />
        </div>

        {#if tokenClass === "bulk"}
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label for="token-max" class="mb-1 block text-sm font-medium text-[var(--ellmgate-text)]">Devices</label>
              <input
                id="token-max"
                type="number"
                class="input-field w-full"
                min="1"
                max={EnrollmentToken.MAX_BULK_ACTIVATIONS}
                bind:value={maxActivations}
              />
            </div>
            <div>
              <label for="token-cap" class="mb-1 block text-sm font-medium text-[var(--ellmgate-text)]">Per hour</label>
              <input
                id="token-cap"
                type="number"
                class="input-field w-full"
                min="1"
                max={EnrollmentToken.MAX_HOURLY_CAP}
                bind:value={hourlyCap}
              />
            </div>
            <div>
              <label for="token-expiry" class="mb-1 block text-sm font-medium text-[var(--ellmgate-text)]">Expires</label>
              <select id="token-expiry" class="select-field w-full" bind:value={expiresInHours}>
                {#each EXPIRY_OPTIONS as option (option.hours)}
                  <option value={option.hours}>{option.label}</option>
                {/each}
              </select>
            </div>
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            The console records an alert when 80% of the devices have enrolled.
          </p>
          <label class="flex items-start gap-2 text-sm text-[var(--ellmgate-text)]">
            <input type="checkbox" bind:checked={requireMak} />
            <span>
              Require a machine attestation key
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]">
                Windows machine enrolment must register a non-exportable attestation key. Enrolments without one are
                refused, so macOS and Linux cannot use this token.
              </span>
            </span>
          </label>
        {/if}

        {#if errorMessage}
          <div class="alert-error rounded-lg px-3 py-2 text-sm" role="alert">{errorMessage}</div>
        {/if}
      </div>

      <div class="flex justify-end gap-3 border-t border-[var(--ellmgate-border)] px-6 py-4">
        <button type="button" class="btn-secondary" onclick={close}>Cancel</button>
        <button type="submit" class="btn-primary" disabled={submitting || !label.trim()}>
          {submitting ? "Creating…" : "Create token"}
        </button>
      </div>
    </form>
  </div>
{/if}
