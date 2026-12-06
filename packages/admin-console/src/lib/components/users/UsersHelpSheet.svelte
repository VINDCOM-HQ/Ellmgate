<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"

  let { open = $bindable(false) }: { open?: boolean } = $props()
</script>

<Sheet bind:open title="Managing Users" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        User accounts are created automatically when someone signs in through your identity provider for the first time. There is no manual user creation &mdash; human users appear here after their initial SSO login.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Service accounts</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>
            Use <strong class="text-[var(--ellmgate-text)]">Show service accounts</strong> to include integration key service accounts in the list.
            These are synthetic users created when an integration access key is assigned to a user &mdash; they do not sign in via SSO.
          </p>
          <p class="text-xs text-slate-400 pt-2 border-t border-[var(--ellmgate-border)]">
            Service accounts display a cyan badge, inherit roles from their integration key (not IdP groups), and show <strong class="text-[var(--ellmgate-text-secondary)]">Manage in Keys</strong> instead of Enable/Disable. Revoke the key on the Integration Keys page to remove access.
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
            <strong class="text-[var(--ellmgate-text-secondary)]">Role</strong> — users matched to a role (IdP groups for humans; key-assigned roles for service accounts).
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Keys</strong> — users with or without integration access keys.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Never logged in</strong> — provisioned users who have not completed SSO yet.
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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Display name and email address sourced from your identity provider.</td>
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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">For human users: roles matched via IdP group membership. For service accounts: roles assigned on the integration key. Configure group mappings on the <a href="/roles" class="text-blue-600 dark:text-blue-400 hover:underline">Roles</a> page.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Keys</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Integration access key labels assigned to this user. Create and revoke keys on the <a href="/integration-access-keys" class="text-blue-600 dark:text-blue-400 hover:underline">Integration Keys</a> page.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Last Login</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Most recent SSO authentication timestamp.</td>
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
          <p class="text-xs text-slate-400 pt-2 border-t border-[var(--ellmgate-border)]">
            Disabling is reversible and does not delete usage history. Use it for urgent access revocation without waiting for IdP group changes.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">User Detail Panel</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">Click any user row to open a detail panel showing:</p>
        <ul class="space-y-1.5 text-[var(--ellmgate-text-secondary)] list-disc list-inside">
          <li>IdP user ID and internal account ID</li>
          <li>First seen, last login, and last updated timestamps</li>
          <li>Matched roles (IdP groups for humans; integration key roles for service accounts)</li>
          <li>Integration access keys assigned to the user</li>
          <li>Primary department assignment and membership history</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">How Role Matching Works</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>When a user authenticates, their IdP group memberships are checked against each role&rsquo;s configured group IDs.</p>
          <p>Roles with no IdP groups match <strong class="text-[var(--ellmgate-text)]">all</strong> users. A user can match multiple roles; when they do, the most restrictive permission wins.</p>
          <p class="text-xs text-slate-400 pt-2 border-t border-[var(--ellmgate-border)]">
            Role permissions (tools, models, file patterns) are configured on the <a href="/roles" class="text-blue-600 dark:text-blue-400 hover:underline">Roles</a> page, not here.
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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">They have not logged in via SSO yet. Ask them to authenticate once.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">No roles matched</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Verify IdP group IDs on the Roles page match the user&rsquo;s groups in your identity provider.</td>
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
