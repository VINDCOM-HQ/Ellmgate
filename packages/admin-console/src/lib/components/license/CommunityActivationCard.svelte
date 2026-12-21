<script lang="ts">
  import { enhance } from "$app/forms"
  import { Sparkles } from "@lucide/svelte"
  import ActivationPrivacyNotice from "#lib/components/ActivationPrivacyNotice.svelte"

  let {
    canManage,
    serverConfigured,
    onSettled,
  }: {
    canManage: boolean
    serverConfigured: boolean
    onSettled: (update: () => Promise<void>, succeeded: boolean) => Promise<void>
  } = $props()

  let activating = $state(false)
</script>

<section class="card flex flex-col gap-4 p-6" aria-labelledby="community-activation-title">
  <div class="flex items-start justify-between gap-3">
    <div>
      <h3 id="community-activation-title" class="font-display text-lg font-semibold text-[var(--ellmgate-text)]">Community</h3>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Free. Activates online in one step, no key needed.</p>
    </div>
    <span class="badge badge-blue shrink-0">Free</span>
  </div>

  <form
    method="POST"
    action="?/activateCommunity"
    use:enhance={() => {
      activating = true
      return async ({ update, result }) => {
        activating = false
        await onSettled(update, result.type === "success")
      }
    }}
    class="mt-auto flex flex-col gap-4"
  >
    <ActivationPrivacyNotice kind="activate" />
    <div>
      <button
        type="submit"
        disabled={activating || !serverConfigured || !canManage}
        class="btn-primary inline-flex items-center gap-2"
      >
        <Sparkles class="h-4 w-4" aria-hidden="true" />
        {activating ? "Activating…" : "Activate Community license"}
      </button>
    </div>
  </form>
</section>
