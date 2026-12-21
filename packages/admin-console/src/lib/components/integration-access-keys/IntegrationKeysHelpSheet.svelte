<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"

  let {
    open = $bindable(false),
    gatewayBaseUrl,
  }: { open?: boolean; gatewayBaseUrl: string } = $props()
</script>

<Sheet bind:open title="Integration Access Keys" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
        <p>
          Integration keys are long-lived <code class="font-mono text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded">igk_…</code> Bearer tokens for server-side automation. External platforms call the <strong>Ellmgate Gateway</strong> — not Admin Console — with OpenAI-compatible requests. Provider API keys stay here; the gateway fetches them server-side.
        </p>

        <div>
          <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Filtering &amp; sorting</h3>
          <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
            <li>
              <strong class="text-[var(--ellmgate-text-secondary)]">Search</strong> — matches platform label, assigned user, roles, models, IP entries, or status.
            </li>
            <li>
              <strong class="text-[var(--ellmgate-text-secondary)]">Status</strong> — active, expired, or revoked keys. Use <strong class="text-[var(--ellmgate-text-secondary)]">Show revoked keys</strong> to include revoked rows in the list.
            </li>
            <li>
              <strong class="text-[var(--ellmgate-text-secondary)]">Role / User</strong> — keys assigned to a role or user, or left unassigned as service accounts.
            </li>
            <li>
              <strong class="text-[var(--ellmgate-text-secondary)]">Models</strong> — keys with an explicit model allowlist vs keys that inherit all role-visible models.
            </li>
            <li>
              <strong class="text-[var(--ellmgate-text-secondary)]">IP allowlist</strong> — keys with or without source IP restrictions.
            </li>
            <li>
              <strong class="text-[var(--ellmgate-text-secondary)]">Sort</strong> — platform, assigned user, status, recently created, or expires soon.
            </li>
          </ul>
        </div>

        <div>
          <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Column reference</h3>
          <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
            <table class="w-full text-left text-sm">
              <thead class="bg-[var(--ellmgate-background)]">
                <tr>
                  <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Column</th>
                  <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-[var(--ellmgate-border)]">
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Platform</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Label identifying the external platform (e.g. n8n). Shown in Agent Fleet and Observability.</td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Assigned to</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">User attributed for usage and audit; key roles grant access independently. A key with no user shows as unassigned.</td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Roles</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Roles whose models and policies apply to gateway requests using this key.</td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Models</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Explicit model allowlist, or &ldquo;All allowed&rdquo; when empty (inherits all role-visible models).</td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">IP allowlist</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Source IP or CIDR restrictions. &ldquo;All&rdquo; when unrestricted.</td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Rate limit</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Requests per minute cap (default 120 when unset).</td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Expires</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Optional expiry timestamp, or never.</td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Status</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Active, expired, or revoked.</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Create key form</h3>
          <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
            <li><strong class="text-[var(--ellmgate-text-secondary)]">Platform</strong> — required label (max 255 characters).</li>
            <li><strong class="text-[var(--ellmgate-text-secondary)]">Acts as</strong> — leave as its own service account, which is created with the key and does not depend on any person, or pick an enabled human user to attribute traffic to instead.</li>
            <li><strong class="text-[var(--ellmgate-text-secondary)]">Roles</strong> — at least one role required; determines models and policies.</li>
            <li><strong class="text-[var(--ellmgate-text-secondary)]">Allowed models</strong> — either every model the selected roles allow, or a tick-list narrowing it to specific configured models.</li>
            <li><strong class="text-[var(--ellmgate-text-secondary)]">IP allowlist</strong> — optional IPv4/IPv6 addresses or CIDR blocks, one per line.</li>
            <li><strong class="text-[var(--ellmgate-text-secondary)]">Expires in hours / Rate limit</strong> — optional TTL and requests-per-minute cap.</li>
          </ul>
        </div>

        <div>
          <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">One-time token display</h3>
          <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
            <p>
              After creation, the full <code class="text-xs font-mono bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded">igk_…</code> token is shown once in a modal.
              Copy it immediately &mdash; it cannot be retrieved again. Use it as the API key with base URL <code class="text-xs font-mono">{gatewayBaseUrl}</code>.
            </p>
          </div>
        </div>

        <div>
          <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">n8n / OpenAI-compatible setup</h3>
          <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
            <table class="w-full text-left text-sm">
              <thead class="bg-[var(--ellmgate-background)]">
                <tr>
                  <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Field</th>
                  <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Value</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-[var(--ellmgate-border)]">
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Base URL</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] font-mono text-xs break-all">
                    {gatewayBaseUrl}
                  </td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">API key</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Your <code class="font-mono text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded">igk_…</code> token</td>
                </tr>
                <tr>
                  <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Model</td>
                  <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] font-mono text-xs">provider_id/model_id (e.g. azure/my-deployment)</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Before creating a key</h3>
          <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
            <li>Add and enable models under <strong>Configuration → Agent → Models</strong>.</li>
            <li>Assign roles that can access those models (or leave models unrestricted).</li>
            <li>Select matching roles when creating the key.</li>
          </ul>
        </div>
      </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button type="button" class="btn-primary" onclick={() => { open = false }}>Got it</button></div>
  {/snippet}
</Sheet>
