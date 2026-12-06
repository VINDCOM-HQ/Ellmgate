<script lang="ts">
  import { ShieldCheck } from "@lucide/svelte"
  import {
    ACTIVATION_PRIVACY_POLICY_URL,
    activationPrivacyNotice,
    type ActivationNoticeKind,
  } from "#lib/activation-privacy-notice.ts"

  let { kind }: { kind: ActivationNoticeKind } = $props()

  const notice = $derived(activationPrivacyNotice(kind))
</script>

<p class="flex items-start gap-2 text-xs leading-relaxed text-[var(--ellmgate-text-secondary)]" data-testid="activation-privacy-notice">
  <ShieldCheck class="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
  <span>
    {notice.sent}
    {notice.purpose}
    <a
      href={ACTIVATION_PRIVACY_POLICY_URL}
      target="_blank"
      rel="noopener noreferrer"
      class="text-[var(--ellmgate-accent)] underline underline-offset-2 hover:no-underline"
    >Privacy policy</a>
  </span>
</p>
