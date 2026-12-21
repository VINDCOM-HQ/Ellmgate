<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"

  let { open = $bindable(false) }: { open?: boolean } = $props()
</script>

<Sheet bind:open title="Configuring Policies" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Policies define fine-grained permission rules that govern agent behavior. Unlike roles, which set broad defaults for the people who hold them, policies let you target specific tools, file patterns, shell commands, and models. Admin policies always override local user or project configuration.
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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Precedence, unique for each policy except content filters and attachment policies. Policies are checked from the top of the list; the first one that matches decides. A higher priority puts a policy higher. Drag a policy, or use its move buttons or the arrow keys on its handle, to reorder.</td>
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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">What the rule applies to: <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">shell</code>, <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">edit</code>, <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">capability:file_delete</code>, etc.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Pattern</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Narrows scope: <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">*</code> matches all, or use globs like <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">*.env</code>, <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">git push</code>.</td>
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
            <li>Organisation controls are checked first, across every policy that applies; the strictest wins whatever the order.</li>
            <li>Custom rules are then <strong class="text-[var(--ellmgate-text)]">checked from the top of the list; the first policy that matches decides</strong>, so a policy higher in the list beats one lower down, whether it allows or blocks.</li>
            <li>A tool rule, a capability rule and a write, delete, read, network or env intent rule are separate checks: a command must pass each one that matches it, and an intent rule that denies always wins.</li>
            <li>Admin policies override any local developer configuration.</li>
          </ol>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] pt-2 border-t border-[var(--ellmgate-border)]">
            If no rule matches a gated tool call, the agent falls back to asking the user for approval — it does not silently allow it. Put broad defaults at the bottom of the list and specific exceptions above them.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Inline Rule Editing</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">Click any policy row to open it in the side panel, where you can add, edit, or remove rules with the full editor — permission, pattern, action, and optional shell intent matchers — plus capability and file-edit quick-add controls.</p>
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
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">delete</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Path glob (e.g. <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">/etc/**</code>, <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">*.env</code>), plus optional Recursive/Force flag matchers (e.g. set Recursive: Yes to target <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">rm -rf</code> specifically without also catching a non-recursive <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">rm -f</code>)</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">write</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Path glob for write operations</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">read</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Path glob for read operations</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">network</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">URL glob (e.g. <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">https://api.internal/*</code>)</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">env</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Environment variable glob (e.g. <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">AWS_*</code>)</td></tr>
            </tbody>
          </table>
        </div>
        <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-2">Leave intent as &ldquo;Literal pattern&rdquo; to match the raw permission/pattern fields instead.</p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Organisation Controls</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">
          Tool access policies start with organisation controls: named, versioned controls such as Read-Only, No file deletion, No network, No interpreters or scripts and Maximum restriction. Each covers the agent's own tools and every shell, nested shell, language and script, and refuses a command it cannot check. When several policies apply, the strictest control wins whatever the priority. Controls never turn the OS sandbox on; use Sandbox Policies for that.
        </p>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-1 text-xs text-[var(--ellmgate-text-secondary)]">
          <div><strong class="text-[var(--ellmgate-text)]">Custom rules:</strong> your own rules, checked after the controls, can only tighten. A rule a control on the same policy overrides is marked. Custom rules are the administrator's responsibility.</div>
          <div><strong class="text-[var(--ellmgate-text)]">Policy settings:</strong> choose whether a blocked action ends the agent's turn or lets it continue, and the per-turn and per-session limits.</div>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Who a Policy Applies To</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Users get their access through roles on the <a href="/roles" class="text-[var(--ellmgate-info)] hover:underline">Roles</a> page, so roles are the main way to target a policy. Add specific users only for exceptions; a policy applies to holders of any selected role and to every selected user. Leave both empty to apply a policy to all users. At the same priority a user policy wins over a role policy, which wins over an all-users policy. Policies complement role permissions &mdash; both are evaluated together.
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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Check the order &mdash; a policy higher in the list that matches the same action decides first.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">LLM bypasses shell restriction</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Use capabilities instead of literal command patterns. A capability blocks the action in every tool and shell; a literal pattern only matches the command text as written.</td>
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
