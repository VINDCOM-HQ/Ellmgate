<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"

  let { open = $bindable(false) }: { open?: boolean } = $props()
</script>

<Sheet bind:open title="Configuring Policies" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Policies define fine-grained permission rules that govern agent behavior. Unlike roles, which set broad defaults per IdP group, policies let you target specific tools, file patterns, shell commands, and models. Admin policies always override local user or project configuration.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Column Reference</h3>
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
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Name</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Policy name. Click a row to open it in the side panel and manage rules.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Type</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Resource category: tool, file, directory, model, or custom.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Rules</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Count of permission/pattern/action tuples in this policy.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Applies to</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Scoped roles and the number of specific users, or &ldquo;All users&rdquo; when neither is selected.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Priority</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Evaluation order. Lower numbers run first; higher numbers override on conflict.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Status</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Click the badge to enable or disable without deleting the policy.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Policy Types</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2">
          <div><span class="badge badge-blue text-[10px]">tool</span> Shell (bash), file edits, web fetch/search, and other agent tools</div>
          <div><span class="badge badge-amber text-[10px]">file</span> File read/write access by glob pattern (permission: <code class="text-xs">edit</code> or <code class="text-xs">read</code>)</div>
          <div><span class="badge badge-amber text-[10px]">directory</span> Directory listing/access patterns (permission: <code class="text-xs">list</code> or <code class="text-xs">external_directory</code>)</div>
          <div><span class="badge badge-purple text-[10px]">model</span> Reserved for future model-usage rules — <strong>not enforced by the agent runtime yet</strong>; use the Models page to restrict model access today</div>
          <div><span class="badge badge-gray text-[10px]">custom</span> Advanced custom permission types</div>
          <div><span class="badge badge-red text-[10px]">content_filter</span> Patterns checked by the gateway against every chat prompt; a match blocks the turn with the rule's reason</div>
          <div><span class="badge badge-green text-[10px]">attachment</span> Whether chats may carry file attachments, the per-file and total size limits, the number of files and the allowed file types. The gateway checks every attached file before it reaches a provider. It applies to the whole deployment; with several enabled, the strictest value of each limit applies</div>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Rule Structure</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Part</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Permission</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">What the rule applies to: <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">shell</code>, <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">edit</code>, <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">bash:file_delete</code>, etc.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Pattern</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Narrows scope: <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">*</code> matches all, or use globs like <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">*.env</code>, <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">git push</code>.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Action</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]"><span class="badge badge-green text-[10px]">allow</span> runs silently. <span class="badge badge-amber text-[10px]">ask, allow for session</span> prompts, and the user may approve the rest of that session. <span class="badge badge-amber text-[10px]">ask every time</span> prompts on every use and remembers nothing. <span class="badge badge-red text-[10px]">deny</span> blocks.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">How Policies Are Evaluated</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <ol class="space-y-1.5 list-decimal list-inside">
            <li>Enabled policies are sorted by priority (lowest number first).</li>
            <li>Rules are evaluated sequentially for each tool or action request.</li>
            <li>The <strong class="text-[var(--ellmgate-text)]">last matching rule wins</strong>.</li>
            <li>Admin policies override any local developer configuration.</li>
          </ol>
          <p class="text-xs text-slate-400 pt-2 border-t border-[var(--ellmgate-border)]">
            If no rule matches a gated tool call, the agent falls back to asking the user for approval — it does not silently allow it. Layer broad defaults at low priority and specific overrides at higher priority.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Inline Rule Editing</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">Click any policy row to open it in the side panel, where you can add, edit, or remove rules with the full editor — permission, pattern, action, and optional shell intent matchers — plus shell-category and file-edit quick-add controls.</p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Shell Intent Matchers</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">For tool policies, each rule can use a shell intent matcher instead of a literal command pattern. Intents match the parsed operation regardless of which shell the LLM chooses (bash, PowerShell, cmd, WSL):</p>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Intent</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Matcher</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">delete</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Path glob (e.g. <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">/etc/**</code>, <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">*.env</code>), plus optional Recursive/Force flag matchers (e.g. set Recursive: Yes to target <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">rm -rf</code> specifically without also catching a non-recursive <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">rm -f</code>)</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">write</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Path glob for write operations</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">read</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Path glob for read operations</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">network</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">URL glob (e.g. <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">https://api.internal/*</code>)</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">env</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Environment variable glob (e.g. <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">AWS_*</code>)</td></tr>
            </tbody>
          </table>
        </div>
        <p class="text-xs text-slate-400 mt-2">Leave intent as &ldquo;Literal pattern&rdquo; to match the raw permission/pattern fields instead.</p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Shell Capability Controls</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">
          For tool policies, use shell capability categories to block entire classes of operations across bash, PowerShell, and cmd.exe. Categories use <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">bash:&lt;category&gt;</code> permissions (e.g. <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">bash:network_outbound</code>).
        </p>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-1 text-xs text-slate-400">
          <div><strong class="text-[var(--ellmgate-text-secondary)]">Templates:</strong> Read-Only Mode, Block Destructive, Block Network, Sandbox Mode</div>
          <div><strong class="text-[var(--ellmgate-text-secondary)]">Categories:</strong> file deletion, network access, privilege escalation, package install, git destructive, and more</div>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">File Edit Controls</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>Use the <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">edit</code> permission to control file modifications. All edit tools (edit, write, patch, multiedit) evaluate against this permission.</p>
          <p>Quick templates: <strong class="text-[var(--ellmgate-text)]">Require Approval for All Edits</strong> or <strong class="text-[var(--ellmgate-text)]">Read-Only Agent</strong>. Protect sensitive patterns like <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">*.env</code>, <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">*.key</code>, and <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">.github/*</code>.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Who a Policy Applies To</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Users get their access through roles on the <a href="/roles" class="text-blue-600 dark:text-blue-400 hover:underline">Roles</a> page, so roles are the main way to target a policy. Add specific users only for exceptions; a policy applies to holders of any selected role and to every selected user. Leave both empty to apply a policy to all users. At the same priority a user policy wins over a role policy, which wins over an all-users policy. Policies complement role permissions &mdash; both are evaluated together.
        </p>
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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Rule not blocking as expected</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Check priority &mdash; a higher-priority policy may override. Remember last match wins within evaluation order.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">LLM bypasses shell restriction</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Use shell capability categories instead of literal command patterns. Categories block across bash, PowerShell, and cmd.exe.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Changes not applied</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Ensure the policy is enabled. Changes propagate on the next agent config sync (typically within seconds).</td>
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
