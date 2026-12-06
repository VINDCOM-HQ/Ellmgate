<script lang="ts">
  import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
  import { EnrollmentInstructions } from "#lib/components/enrollment/enrollment-instructions.ts"

  let {
    created = $bindable(null),
    consoleUrl,
    fingerprint = null,
    development = false,
  }: {
    created?: EnrollmentToken.Created | null
    consoleUrl: string
    fingerprint?: string | null
    development?: boolean
  } = $props()

  let copied = $state<"token" | "link" | null>(null)

  let instructions = $derived(
    created
      ? EnrollmentInstructions.build({
          tokenClass: created.tokenClass,
          consoleUrl,
          fingerprint,
          development,
          makRequired: created.makRequirement === "required",
        })
      : null,
  )

  async function copy(kind: "token" | "link", value: string): Promise<void> {
    await navigator.clipboard.writeText(value)
    copied = kind
    setTimeout(() => {
      copied = null
    }, 2000)
  }

  function done(): void {
    created = null
    copied = null
  }
</script>

{#if created && instructions}
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
    role="dialog"
    aria-modal="true"
    aria-labelledby="enrolment-token-created-title"
  >
    <div class="card flex max-h-[90vh] w-full max-w-2xl flex-col">
      <div class="border-b border-[var(--ellmgate-border)] px-6 py-4">
        <h3 id="enrolment-token-created-title" class="text-lg font-semibold text-[var(--ellmgate-text)]">
          Token created: {created.label}
        </h3>
      </div>

      <div class="space-y-4 overflow-y-auto px-6 py-5">
        <div class="alert-warning rounded-lg px-3 py-2 text-sm" role="status">
          This token is shown once. The console keeps only a derived key and cannot show it again.
          {#if created.tokenClass === "bulk"}
            Put it only in your MDM package; do not send it to device owners.
          {:else}
            Send it to the device owner over a trusted channel.
            It enrols one device and expires {EnrollmentToken.LINK_TTL_MINUTES} minutes after creation.
          {/if}
        </div>

        <div>
          <div class="mb-1 flex items-center justify-between">
            <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Enrolment token</span>
            <button type="button" class="btn-ghost text-xs" onclick={() => copy("token", created?.token ?? "")}>
              {copied === "token" ? "Copied" : "Copy token"}
            </button>
          </div>
          <code
            class="block select-all break-all rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-3 font-mono text-xs text-[var(--ellmgate-text)]"
            >{created.token}</code
          >
        </div>

        {#if created.tokenClass !== "bulk"}
          <div>
            <div class="mb-1 flex items-center justify-between">
              <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Enrolment link</span>
              <button
                type="button"
                class="btn-ghost text-xs"
                onclick={() => copy("link", created?.enrollmentLink ?? "")}
              >
                {copied === "link" ? "Copied" : "Copy link"}
              </button>
            </div>
            <code
              class="block select-all break-all rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-3 font-mono text-xs text-[var(--ellmgate-text)]"
              >{created.enrollmentLink}</code
            >
          </div>
        {/if}

        <div class="space-y-1 text-xs text-[var(--ellmgate-text-secondary)]" data-slot="enrolment-fingerprint">
          <span class="font-medium">Deployment fingerprint</span>
          {#if instructions.fingerprint}
            <code
              class="block rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-2 font-mono text-[var(--ellmgate-text)]"
              >{instructions.fingerprint}</code
            >
          {/if}
          <p>{instructions.fingerprintText}</p>
        </div>

        {#each instructions.steps as step (step.title)}
          <div class="space-y-1 text-xs text-[var(--ellmgate-text-secondary)]" data-slot="enrolment-step">
            <p><span class="font-medium text-[var(--ellmgate-text)]">{step.title}.</span> {step.text}</p>
            {#each step.commands as command (command.line)}
              {#if command.label}
                <p class="font-medium">{command.label}</p>
              {/if}
              <code
                class="block break-all rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-2 font-mono text-[var(--ellmgate-text)]"
                >{command.line}</code
              >
            {/each}
            {#if step.note}
              <p>{step.note}</p>
            {/if}
          </div>
        {/each}
      </div>

      <div class="flex justify-end border-t border-[var(--ellmgate-border)] px-6 py-4">
        <button type="button" class="btn-primary" onclick={done}>Done</button>
      </div>
    </div>
  </div>
{/if}
