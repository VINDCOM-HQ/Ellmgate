<script lang="ts">
  import { page } from "$app/state"
  import Sheet from "#lib/components/Sheet.svelte"
  import { identityProviderGroupsAvailable } from "#lib/identity-provider-groups.ts"

  let { open = $bindable(false), ssoConfigured }: { open?: boolean; ssoConfigured: boolean } = $props()

  const groupsLicensed = $derived(identityProviderGroupsAvailable(page.data))

  const cell = "px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top"
  const headCell = "px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top"
  const panel = "bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]"
  const link = "text-[var(--ellmgate-primary)] hover:underline"
</script>

<Sheet bind:open title="Configuring Roles" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        A role is a bundle of console permissions and an agent effort cap, given to a set of people. A person gets every role that applies to them, and their permissions add up.
      </p>

      <div>
        <h3 class="font-semibold mb-3">Who a role applies to</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="{headCell} w-[180px]">Everyone in the organisation</td>
                <td class={cell}>Every person who signs in gets the role. Roles with administrator or reviewer permissions (usage, logs, dashboards, audit trail, fleet) can't apply to everyone.</td>
              </tr>
              <tr>
                <td class={headCell}>Specific users</td>
                <td class={cell}>Only the people you pick. Pick from the <a href="/users" class={link}>Users</a> directory; integration and service accounts are not listed.</td>
              </tr>
              {#if groupsLicensed && ssoConfigured}
                <tr>
                  <td class={headCell}>Identity provider groups</td>
                  <td class={cell}>People whose sign-in token lists one of the group IDs. Only offered when an identity provider is configured.</td>
                </tr>
              {/if}
            </tbody>
          </table>
        </div>
        {#if groupsLicensed && !ssoConfigured}
          <p class="mt-2 text-xs text-[var(--ellmgate-text-secondary)]">
            Identity provider groups can be chosen once an <a href="/identity-provider" class={link}>identity provider</a> is configured.
          </p>
        {/if}
      </div>

      <div>
        <h3 class="font-semibold mb-3">What a role grants</h3>
        <div class={panel}>
          <p><strong class="text-[var(--ellmgate-text)]">Console permissions</strong> are tick boxes grouped into Administration, Usage &amp; departments, and Operations &amp; observability. Items marked Enterprise unlock screens that need an Enterprise licence.</p>
          <p><strong class="text-[var(--ellmgate-text)]">Thinking effort</strong> caps how hard agents may think. With several roles, the lowest cap wins.</p>
          <p class="text-xs pt-2 border-t border-[var(--ellmgate-border)]">
            Tool, file and content rules are set on <a href="/policies" class={link}>Policies</a> and scoped to roles there. Model access is set on <a href="/models" class={link}>Models</a>. The role panel lists the policies and models that currently apply to the role.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-3">Built-in roles</h3>
        <div class={panel}>
          <p>Roles marked <span class="badge badge-purple text-[10px]">System</span> are built in and can't be deleted or renamed, and their permissions are fixed. You can still change who holds them. Only a Global Administrator can change roles that carry console permissions.</p>
          <p class="text-xs pt-2 border-t border-[var(--ellmgate-border)]">
            The Admin role must always keep at least one person, so the last user can't be removed from it.
          </p>
          {#if !groupsLicensed}
            <p class="text-xs">
              The console owner account holds Global Administrator from setup. The roles list shows this as Console owner.
            </p>
          {/if}
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-3">Integration key service accounts</h3>
        <div class={panel}>
          <p>Integration access keys carry their roles directly. Change a service account's roles on the <a href="/integration-access-keys" class={link}>Integration Keys</a> page.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-3">Troubleshooting</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class={cell}>"Can't apply to everyone"</td>
                <td class={cell}>The role grants administrator or reviewer permissions. Choose Specific users instead.</td>
              </tr>
              <tr>
                <td class={cell}>A person is missing from the picker</td>
                <td class={cell}>They are disabled, an integration account, or haven't signed in yet. Check the <a href="/users" class={link}>Users</a> page.</td>
              </tr>
              <tr>
                <td class={cell}>Changes not reaching agents</td>
                <td class={cell}>Agents pick up role changes on their next config sync, within seconds. No restart is needed.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { open = false }}>Got it</button></div>
  {/snippet}
</Sheet>
