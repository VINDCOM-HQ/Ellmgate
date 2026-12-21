<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"
  import { TenantSettings } from "#lib/tenant-settings.ts"
  import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"

  let {
    open = $bindable(false),
    ssoLicensed,
    retentionLicensed,
  }: { open?: boolean; ssoLicensed: boolean; retentionLicensed: boolean } = $props()

  const cell = "px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top"
  const headCell = "px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top"
  const panel = "rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4 space-y-2 text-[var(--ellmgate-text-secondary)]"
  const link = "text-[var(--ellmgate-primary)] hover:underline"
  const strong = "text-[var(--ellmgate-text)]"
</script>

<Sheet bind:open title="Settings" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Settings apply to the whole deployment. Pick a section on the left; each section saves on its own, except Tenant and
        Sign-in sessions, which share one Save button. Saving needs the Manage the platform permission, and every change is
        recorded in the audit trail.
      </p>

      <div data-testid="settings-help-sessions">
        <h3 class="font-semibold mb-3">Tenant and sign-in sessions</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr><td class="{headCell} w-[170px]">Tenant enabled</td><td class={cell}>When off, the gateway refuses every AI request from agents, apps and integration keys. The console stays available so you can turn it back on, and asks you to confirm before a disable is saved.</td></tr>
              <tr><td class={headCell}>Slug</td><td class={cell}>Set when the tenant is created. The API refuses any change.</td></tr>
              <tr><td class={headCell}>PCI mode</td><td class={cell}>Caps the console idle timeout at {TenantSettings.PCI_MAX_CONSOLE_IDLE_MINUTES} minutes (PCI DSS 8.2.8) and requires at least one letter and one digit in new local passwords (PCI DSS 8.3.6).</td></tr>
              <tr><td class={headCell}>Idle timeouts</td><td class={cell}>Console: {TenantSettings.CONSOLE_IDLE_MIN_MINUTES} to {TenantSettings.CONSOLE_IDLE_SLIDER_MAX_MINUTES} minutes. Agents: 1 to 480 minutes. Idle timeouts cannot be turned off.</td></tr>
              <tr><td class={headCell}>Session durations</td><td class={cell}>Console: {SessionTimeoutPolicy.MIN_ABSOLUTE_HOURS} to {SessionTimeoutPolicy.CONSOLE_SLIDER_MAX_ABSOLUTE_HOURS} hours. Agents: {SessionTimeoutPolicy.MIN_ABSOLUTE_HOURS} to {SessionTimeoutPolicy.AGENT_SLIDER_MAX_ABSOLUTE_HOURS} hours (7 days). A session ends when its duration runs out, however active it is.</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div data-testid="settings-help-encryption">
        <h3 class="font-semibold mb-3">Encryption and keys</h3>
        <div class={panel}>
          <p>Stored secrets are encrypted with a per-tenant <strong class={strong}>data key</strong>. The data key is stored only wrapped by a <strong class={strong}>key-encryption key</strong> held by the key provider: the built-in <code>ENCRYPTION_KEY</code>, or an external service chosen with <code>KEY_PROVIDER</code>.</p>
          <p><strong class={strong}>Back up the key-encryption key apart from the database.</strong> Without it, no stored secret in a restored database can be decrypted.</p>
          <p><strong class={strong}>Rotating the data key</strong> creates a new key version that new secrets use at once. A background job moves stored secrets to it in small batches; every secret stays readable, and the old version is retired only when nothing uses it. Cancelling keeps the old version active. Rotate on your crypto period (365 days unless <code>DEK_CRYPTO_PERIOD_DAYS</code> says otherwise), or at once if you suspect the key is compromised. An overdue key is flagged here and in the audit trail; it is never refused.</p>
          <p>The <strong class={strong}>deployment recovery key</strong> lets a console rebuilt after losing its database prove it is still your deployment, so enrolled devices keep working. Store it offline. Only the deployment owner can generate or rotate it: local accounts re-enter their password, and single sign-on accounts must have signed in within the last five minutes.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-3">Security</h3>
        <div class={panel}>
          <p><strong class={strong}>Config signing.</strong> Devices pin the signing key, so rotation has two steps: prepare the next key, wait until devices have checked in, then promote it. Devices offline for longer than four rotations must be enrolled again.</p>
          <p><strong class={strong}>Enrolled devices.</strong> Enforce admits agents only from enrolled or recently attested devices, at the console and the gateway. Report only admits every device and records who would be refused.</p>
          <p><strong class={strong}>Session exports.</strong> Controls how people share sealed session snapshots with named colleagues. Apps pick up changes at their next configuration refresh.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-3">Network and email</h3>
        <div class={panel}>
          <p><strong class={strong}>Network proxy.</strong> Managed devices send gateway, console, web and MCP traffic through it and ignore proxy environment variables. Localhost traffic never uses it. Saved credentials are encrypted and never shown again; changing the proxy URL means entering them again. Agent tools get the proxy without credentials unless you share them.</p>
          <p><strong class={strong}>Trusted certificate authorities</strong> are added to the public roots devices trust, for example a TLS-inspecting proxy's. Each must be a current authority (CA:true). Devices never turn certificate checks off.</p>
          <p><strong class={strong}>Email.</strong> The console sends alerts through this mail server over TLS 1.2 or later with a verified certificate. The password is encrypted and never shown again.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-3">Operations</h3>
        <div class={panel}>
          <p><strong class={strong}>Logging.</strong> One default level with optional overrides per component. Clients apply it at their next configuration sync and the gateway at its next trust sync. With no default level set, every component keeps its built-in level. Upgrade the gateway and devices before setting a level.</p>
          {#if retentionLicensed}
            <p><strong class={strong}>Data retention.</strong> How long service logs, trace spans and the audit trail are kept. A scheduled job deletes older rows in small batches.</p>
          {/if}
          <p><strong class={strong}>System status.</strong> Database and Redis are set with <code>DATABASE_URL</code> and <code>REDIS_URL</code> when the console is deployed and cannot be changed here.{#if ssoLicensed} Single sign-on is managed on the <a href="/identity-provider" class={link}>Identity Provider</a> page.{/if}</p>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { open = false }}>Got it</button></div>
  {/snippet}
</Sheet>
