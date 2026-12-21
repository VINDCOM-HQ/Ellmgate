<script lang="ts">
  import type { Snippet } from "svelte"
  import { CircleAlert, CircleCheck, TriangleAlert } from "@lucide/svelte"

  let {
    tone = "warning",
    role,
    testId,
    children,
  }: {
    tone?: "warning" | "error" | "success"
    role?: "status" | "alert"
    testId?: string
    children: Snippet
  } = $props()

  const Icon = $derived(tone === "success" ? CircleCheck : tone === "error" ? CircleAlert : TriangleAlert)
</script>

<div class="alert alert-{tone} settings-notice" data-tone={tone} {role} data-testid={testId}>
  <Icon class="settings-notice-icon" aria-hidden="true" />
  <div class="settings-notice-body">{@render children()}</div>
</div>

<style>
  .settings-notice {
    align-items: flex-start;
  }

  .settings-notice :global(.settings-notice-icon) {
    width: 1rem;
    height: 1rem;
    flex-shrink: 0;
    margin-top: 0.125rem;
  }

  .settings-notice[data-tone="warning"] :global(.settings-notice-icon) {
    color: var(--ellmgate-warning);
  }

  .settings-notice[data-tone="error"] :global(.settings-notice-icon) {
    color: var(--ellmgate-error);
  }

  .settings-notice[data-tone="success"] :global(.settings-notice-icon) {
    color: var(--ellmgate-success);
  }

  .settings-notice-body {
    min-width: 0;
    line-height: 1.25rem;
    color: var(--ellmgate-text);
  }
</style>
