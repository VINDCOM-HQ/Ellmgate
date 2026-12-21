<script lang="ts">
  import { page } from "$app/state"
  import Sheet from "#lib/components/Sheet.svelte"
  import { identityProviderGroupsAvailable } from "#lib/identity-provider-groups.ts"

  let { open = $bindable(false) }: { open?: boolean } = $props()

  const groupsLicensed = $derived(identityProviderGroupsAvailable(page.data))
  const localAccounts = $derived(page.data.authMode === "local")
  const link = "text-[var(--ellmgate-primary)] hover:underline"
</script>

<Sheet bind:open title="Managing Users" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        {#if localAccounts}
          User accounts are local to this console. Holders of Manage users create them with <strong>Add user</strong> and a temporary password, and each person chooses their own password the first time they sign in.
        {:else}
          User accounts are created automatically when someone signs in through your identity provider for the first time. There is no manual user creation &mdash; human users appear here after their initial SSO login.
        {/if}
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Service accounts</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>
            Use <strong class="text-[var(--ellmgate-text)]">Show service accounts</strong> to include integration key service accounts in the list.
            These are synthetic users created when an integration access key is assigned to a user &mdash; they never sign in themselves.
          </p>
          <p class="text-xs pt-2 border-t border-[var(--ellmgate-border)]">
            Service accounts display a cyan badge, inherit roles from their integration key{groupsLicensed ? " (not IdP groups)" : ""}, and show <strong class="text-[var(--ellmgate-text-secondary)]">Manage in Keys</strong> instead of Enable/Disable. Revoke the key on the Integration Keys page to remove access.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Filtering &amp; sorting</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Search</strong> — matches display name, email, or integration key label.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Status</strong> — active or disabled accounts.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Department</strong> — primary department, including unassigned users.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Role</strong> — users matched to a role ({groupsLicensed ? "IdP groups" : "assigned roles"} for humans; key-assigned roles for service accounts).
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Keys</strong> — users with or without integration access keys.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Never logged in</strong> — users who have not signed in yet.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Sort</strong> — name, last login, recently added, or status.
          </li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Column Reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[120px]">Column</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">User</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">{localAccounts ? "Display name and email address of the account." : "Display name and email address sourced from your identity provider."}</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Status</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Active users can authenticate and use agents. Disabled users are blocked from signing in.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Department</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Primary department for cost centre and quota attribution. Assign in the user detail panel.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Roles</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  {#if groupsLicensed}
                    For human users: roles matched via IdP group membership. For service accounts: roles assigned on the integration key. Configure group mappings on the <a href="/roles" class={link}>Roles</a> page.
                  {:else}
                    For human users: roles they are assigned and roles that apply to everyone. For service accounts: roles assigned on the integration key. Assign roles on the <a href="/roles" class={link}>Roles</a> page.
                  {/if}
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Keys</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Integration access key labels assigned to this user. Create and revoke keys on the <a href="/integration-access-keys" class={link}>Integration Keys</a> page.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Last Login</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Most recent sign-in time.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Actions</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Enable or disable human users without deleting the account or usage history. Service accounts show <strong class="text-[var(--ellmgate-text-secondary)]">Manage in Keys</strong> &mdash; revoke the integration key to block gateway access.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Enabling and Disabling Users</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2">
          <div><span class="badge badge-green text-[10px]">Active</span> User can authenticate and use AI agents normally.</div>
          <div><span class="badge badge-red text-[10px]">Disabled</span> User is blocked from authenticating. Active agent sessions fail on their next configuration refresh.</div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] pt-2 border-t border-[var(--ellmgate-border)]">
            Disabling is reversible and does not delete usage history. Use it for urgent access revocation{groupsLicensed ? " without waiting for IdP group changes" : ""}.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">User Detail Panel</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">Click any user row to open a detail panel showing:</p>
        <ul class="space-y-1.5 text-[var(--ellmgate-text-secondary)] list-disc list-inside">
          <li>{groupsLicensed ? "IdP user ID" : "Sign-in ID"} and internal account ID</li>
          <li>First seen, last login, and last updated timestamps</li>
          <li>Matched roles ({groupsLicensed ? "from identity provider groups, picked users and roles for everyone" : "from picked users and roles for everyone"}; integration key roles for service accounts)</li>
          <li>Integration access keys assigned to the user</li>
          <li>Primary department assignment and membership history</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">How Role Matching Works</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          {#if groupsLicensed}
            <p>A person holds a role when the role applies to everyone, when they are picked on the role, or when their identity provider groups include one of the role&rsquo;s group IDs. The console owner always holds Global Administrator.</p>
            <p>A role set to identity provider groups with no group IDs applies to <strong class="text-[var(--ellmgate-text)]">nobody</strong>. A person can hold several roles; their permissions add up, and the lowest agent effort cap among them applies.</p>
          {:else}
            <p>A person holds a role when the role applies to everyone or when they are picked on the role. The console owner always holds Global Administrator.</p>
            <p>A person can hold several roles; their permissions add up, and the lowest agent effort cap among them applies.</p>
          {/if}
          <p class="text-xs pt-2 border-t border-[var(--ellmgate-border)]">
            Role permissions (tools, models, file patterns) are configured on the <a href="/roles" class={link}>Roles</a> page, not here.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Troubleshooting</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Symptom</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Resolution</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">User not listed</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">{localAccounts ? "No account exists for them yet. Create one with Add user." : "They have not logged in via SSO yet. Ask them to authenticate once."}</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">No roles matched</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  {#if groupsLicensed}
                    Verify IdP group IDs on the Roles page match the user&rsquo;s groups in your identity provider.
                  {:else}
                    Pick the user under Specific users on the role in the Roles page.
                  {/if}
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Disabled user still has access</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Existing sessions expire on the next config refresh. They will be blocked on their next login attempt.</td>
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
