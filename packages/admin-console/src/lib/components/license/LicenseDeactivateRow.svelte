<script lang="ts">
  import { enhance } from "$app/forms"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"

  let {
    canManage,
    replaceHint,
    onSettled,
  }: {
    canManage: boolean
    replaceHint: boolean
    onSettled: (update: () => Promise<void>, succeeded: boolean) => Promise<void>
  } = $props()

  let deactivating = $state(false)
  let confirming = $state(false)
  let deactivateForm = $state<HTMLFormElement | null>(null)
</script>

<section class="card flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between" aria-labelledby="license-deactivate-title">
  <div>
    <h3 id="license-deactivate-title" class="text-sm font-semibold text-[var(--ellmgate-text)]">Deactivate</h3>
    <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
      {replaceHint
        ? "To replace this licence, deactivate it, then activate the new key."
        : "Returns this deployment to not activated."}
    </p>
  </div>
  <form
    bind:this={deactivateForm}
    method="POST"
    action="?/deactivate"
    class="shrink-0"
    use:enhance={() => {
      deactivating = true
      return async ({ update, result }) => {
        deactivating = false
        await onSettled(update, result.type === "success")
      }
    }}
  >
    <button
      type="button"
      disabled={deactivating || !canManage}
      class="btn-ghost-destructive w-full sm:w-auto"
      onclick={() => {
        confirming = true
      }}
    >
      {deactivating ? "Deactivating…" : "Deactivate license"}
    </button>
  </form>
</section>

<ConfirmDialog
  bind:open={confirming}
  title="Deactivate license"
  message="This deployment returns to not activated and its licensed features turn off."
  confirmLabel="Deactivate license"
  variant="danger"
  onconfirm={() => {
    deactivateForm?.requestSubmit()
  }}
/>
