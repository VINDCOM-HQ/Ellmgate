<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"
  import { EDITIONS_PAGE_URL, LICENSING_DOCS_URL } from "#lib/license-summary.ts"
  import { communityLimitsSentence, communityLimitsSummary } from "@vindcom/platform-core/pricing/edition-limits"

  let { open = $bindable(false) }: { open?: boolean } = $props()

  const cell = "px-4 py-2.5 align-top text-[var(--ellmgate-text-secondary)]"
  const headCell = "w-[150px] px-4 py-2.5 align-top font-medium text-[var(--ellmgate-text)]"
  const link = "text-[var(--ellmgate-primary)] hover:underline"
</script>

<Sheet bind:open title="About licensing" width="2xl">
  {#snippet content()}
    <div class="space-y-6 px-6 py-5 text-sm text-[var(--ellmgate-text)]">
      <p>
        One licence covers this deployment. No edition caps agents or seats. {communityLimitsSentence()}
      </p>

      <div>
        <h3 class="mb-3 font-semibold">Editions</h3>
        <div class="overflow-hidden rounded-lg border border-[var(--ellmgate-border)]">
          <table class="w-full text-left text-sm">
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class={headCell}>Not activated</td>
                <td class={cell}>A state, not an edition. Every licensed feature is off and the gateway refuses model traffic.</td>
              </tr>
              <tr>
                <td class={headCell}>Community</td>
                <td class={cell}>Free. Self-activates online with no key, and unlocks the console assistant and core administration, {communityLimitsSummary()}.</td>
              </tr>
              <tr>
                <td class={headCell}>Enterprise</td>
                <td class={cell}>Launching soon. Needs a licence key and adds SSO, security policies, audit export, observability and more. It never weakens a Community control.</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="mt-2 text-xs text-[var(--ellmgate-text-secondary)]">
          The full comparison is on the <a href={EDITIONS_PAGE_URL} target="_blank" rel="noopener noreferrer" class={link}>editions page</a>.
        </p>
      </div>

      <div>
        <h3 class="mb-3 font-semibold">Activating and replacing</h3>
        <ul class="list-inside list-disc space-y-1.5 text-[var(--ellmgate-text-secondary)]">
          <li>Activation goes through the VINDCOM activation service, so the console needs outbound HTTPS to it.</li>
          <li>Moving from Community to Enterprise: activate the Enterprise key; no deactivation needed.</li>
          <li>Replacing an Enterprise key: deactivate, then activate the new key.</li>
          <li>Each form lists what it sends to VINDCOM before you submit it.</li>
        </ul>
      </div>

      <div>
        <h3 class="mb-3 font-semibold">Status</h3>
        <div class="overflow-hidden rounded-lg border border-[var(--ellmgate-border)]">
          <table class="w-full text-left text-sm">
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class={headCell}>Active</td>
                <td class={cell}>The licence is valid and its features are on.</td>
              </tr>
              <tr>
                <td class={headCell}>Grace period</td>
                <td class={cell}>Expired, but features stay on until the grace period ends.</td>
              </tr>
              <tr>
                <td class={headCell}>Expired</td>
                <td class={cell}>Agent sessions are blocked until a valid licence is activated.</td>
              </tr>
              <tr>
                <td class={headCell}>Suspended or revoked</td>
                <td class={cell}>Turned off at the activation service. Activate a valid licence to restore features.</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="mt-2 text-xs text-[var(--ellmgate-text-secondary)]">
          Last checked is the last time the activation service confirmed this licence. The console checks every three days.
        </p>
      </div>

      <p class="text-xs text-[var(--ellmgate-text-secondary)]">
        More in the <a href={LICENSING_DOCS_URL} target="_blank" rel="noopener noreferrer" class={link}>licensing documentation</a>.
      </p>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex justify-end px-6 py-4">
      <button class="btn-primary" onclick={() => { open = false }}>Got it</button>
    </div>
  {/snippet}
</Sheet>
