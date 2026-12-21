<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"

  let { open = $bindable(false) }: { open?: boolean } = $props()
</script>

<Sheet bind:open title="Configuring Agent Personas" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Personas define AI agent behaviors that are pushed to all enterprise agents. Users cannot override or delete managed personas &mdash; they are enforced by the admin console.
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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Persona identifier with optional color dot. Hidden personas show <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded">(hidden)</code>.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Mode</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]"><span class="badge badge-blue text-[10px]">Primary</span>, <span class="badge badge-purple text-[10px]">Sub-agent</span>, or <span class="badge badge-gray text-[10px]">All</span>.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Model</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Model strategy badge: Inherit, User Choice, Fixed (with model ID), or Routed (with rule count).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Description</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Short summary shown in the agent picker.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Default</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]"><span class="badge badge-green text-[10px]">Default</span> badge on the designated default persona. Other primary personas show a <strong>Set Default</strong> button &mdash; the default is not auto-assigned to the first primary.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Status</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Click the badge to toggle enabled/disabled.</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-2">The persona bound to the admin console assistant shows a <span class="badge badge-purple text-[10px]">Console Assistant</span> badge linking to the Console Assistant page.</p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Configuration Fields</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[140px]">Field</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Name</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  Unique identifier shown in the agent picker. Use lowercase with hyphens.
                  <span class="inline-block mt-1"><code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">code-reviewer</code> <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">security-audit</code></span>
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Mode</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  <div class="space-y-1">
                    <div><span class="badge badge-blue text-[10px]">Primary</span> Selectable as the main agent.</div>
                    <div><span class="badge badge-purple text-[10px]">Sub-agent</span> Available for the primary agent to delegate tasks to.</div>
                    <div><span class="badge badge-gray text-[10px]">All</span> Acts as both primary and sub-agent.</div>
                  </div>
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Model Strategy</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  <div class="space-y-1">
                    <div><span class="badge badge-gray text-[10px]">Inherit</span> Uses the parent/session model. Default for sub-agents.</div>
                    <div><span class="badge badge-blue text-[10px]">User Choice</span> Users can freely select which model to use.</div>
                    <div><span class="badge badge-amber text-[10px]">Fixed</span> Locked to a specific provider/model. Users cannot override.</div>
                    <div><span class="badge badge-purple text-[10px]">Routed</span> Routes to different models based on message complexity, file count, keywords, or agent mode. Define priority-ordered rules with AND-ed conditions.</div>
                  </div>
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Model</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Required when strategy is <span class="badge badge-amber text-[10px]">Fixed</span>. Format: <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">provider/model</code> (e.g. <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1.5 py-0.5 rounded font-mono">anthropic/claude-sonnet-4</code>).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Routing Rules</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  Required when strategy is <span class="badge badge-purple text-[10px]">Routed</span>. Each rule has conditions (AND-ed) and a target model. Evaluated by priority (lowest first), first match wins.
                  <div class="mt-1.5 space-y-0.5 text-xs">
                    <div><strong>Complexity Score</strong> &mdash; composite heuristic (0&ndash;12+) based on message length, code blocks, file refs, and keywords</div>
                    <div><strong>Message Length</strong> &mdash; character count of the user message</div>
                    <div><strong>File Count</strong> &mdash; number of file references detected</div>
                    <div><strong>Keyword Match</strong> &mdash; regex pattern against message text</div>
                    <div><strong>Agent Mode</strong> &mdash; whether running as primary or sub-agent</div>
                  </div>
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">System Prompt</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Instructions prepended to the AI's system context. Defines the persona's behavior, expertise, and constraints.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Description</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Short summary shown alongside the name in the agent picker. Helps users understand when to use this persona.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Colour</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Optional hex colour (<code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">#E74C3C</code>). Shown as a dot beside the agent in the agent picker, and as the current agent's accent, in the TUI, Desktop, VS Code and WebUI. Leave it empty for the theme colour.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Hidden</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Hides from autocomplete. The persona still works if selected explicitly.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Permission Rules</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  Same rule builder as Policies: permission (tool name) + pattern + action. Leave empty to inherit tenant policy rules as-is.
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Tool Access</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  Checkbox grid to quickly deny (or require approval for) entire tools — generates the same rules as adding them by hand.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">How Permission Rules Work</h3>
        <div class="space-y-3">
          <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)]">
            <p class="text-xs text-[var(--ellmgate-text-secondary)] mb-2 font-medium uppercase tracking-wide">Simple &mdash; allow or deny an entire tool</p>
            <p class="text-xs font-mono text-[var(--ellmgate-text)]">Permission: bash &middot; Pattern: * &middot; Action: Deny</p>
          </div>
          <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)]">
            <p class="text-xs text-[var(--ellmgate-text-secondary)] mb-2 font-medium uppercase tracking-wide">Pattern-based &mdash; restrict by file path</p>
            <p class="text-xs font-mono text-[var(--ellmgate-text)]">Permission: edit &middot; Pattern: **/*.md &middot; Action: Allow</p>
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">Allow</code> permits silently,
            <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">Deny</code> blocks,
            <code class="bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">Ask</code> prompts the user for approval each time.
            A tenant policy's own rules apply first — a persona's rules can only narrow what the policy already permits, never loosen it.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Examples</h3>
        <div class="space-y-3">
          <div class="bg-[var(--ellmgate-background)] rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
            <div class="px-4 py-2 bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]/80 border-b border-[var(--ellmgate-border)] flex items-center gap-2">
              <span class="inline-block h-2.5 w-2.5 rounded-full" style="background-color: #E74C3C"></span>
              <span class="font-semibold text-xs text-[var(--ellmgate-text)]">code-reviewer</span>
              <span class="badge badge-blue text-[10px] ml-1">Primary</span>
            </div>
            <div class="px-4 py-3 space-y-1 text-xs">
              <div class="text-[var(--ellmgate-text-secondary)]">Reviews code for quality, security, and best practices</div>
              <div class="font-mono text-[var(--ellmgate-text)] bg-[var(--ellmgate-surface)]/50 rounded px-2 py-1.5 mt-2 border border-[var(--ellmgate-border)]">You are a senior code reviewer. Focus on security vulnerabilities, performance issues, and maintainability. Always suggest concrete improvements with code examples.</div>
              <div class="text-[var(--ellmgate-text-secondary)] mt-1">Permission rules: none (inherits tenant policy)</div>
            </div>
          </div>

          <div class="bg-[var(--ellmgate-background)] rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
            <div class="px-4 py-2 bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]/80 border-b border-[var(--ellmgate-border)] flex items-center gap-2">
              <span class="inline-block h-2.5 w-2.5 rounded-full" style="background-color: #2ECC71"></span>
              <span class="font-semibold text-xs text-[var(--ellmgate-text)]">doc-writer</span>
              <span class="badge badge-purple text-[10px] ml-1">Sub-agent</span>
            </div>
            <div class="px-4 py-3 space-y-1 text-xs">
              <div class="text-[var(--ellmgate-text-secondary)]">Generates documentation and README files</div>
              <div class="font-mono text-[var(--ellmgate-text)] bg-[var(--ellmgate-surface)]/50 rounded px-2 py-1.5 mt-2 border border-[var(--ellmgate-border)]">You are a technical writer. Generate clear, concise documentation with examples. Use markdown formatting.</div>
              <div class="text-[var(--ellmgate-text-secondary)] mt-1">Permission rules: edit / **/*.md / Allow, bash / * / Deny</div>
            </div>
          </div>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Using Personas in the TUI</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)]">
          <div class="space-y-2.5">
            <div class="flex items-start gap-3">
              <kbd class="shrink-0 inline-flex items-center px-2 py-1 text-[11px] font-mono font-semibold bg-[var(--ellmgate-surface)] border border-[var(--ellmgate-border)] rounded shadow-sm text-[var(--ellmgate-text)]">/agents</kbd>
              <span class="text-[var(--ellmgate-text-secondary)]">Type in the prompt to open the agent picker dialog</span>
            </div>
            <div class="flex items-start gap-3">
              <kbd class="shrink-0 inline-flex items-center px-2 py-1 text-[11px] font-mono font-semibold bg-[var(--ellmgate-surface)] border border-[var(--ellmgate-border)] rounded shadow-sm text-[var(--ellmgate-text)]">Tab</kbd>
              <span class="text-[var(--ellmgate-text-secondary)]">Cycle to the next agent your organisation allows; Shift+Tab goes back</span>
            </div>
            <div class="flex items-start gap-3">
              <kbd class="shrink-0 inline-flex items-center px-2 py-1 text-[11px] font-mono font-semibold bg-[var(--ellmgate-surface)] border border-[var(--ellmgate-border)] rounded shadow-sm text-[var(--ellmgate-text)]">/mode</kbd>
              <span class="text-[var(--ellmgate-text-secondary)]">Type in the prompt to cycle agents, the same as Tab</span>
            </div>
            <div class="flex items-start gap-3">
              <kbd class="shrink-0 inline-flex items-center px-2 py-1 text-[11px] font-mono font-semibold bg-[var(--ellmgate-surface)] border border-[var(--ellmgate-border)] rounded shadow-sm text-[var(--ellmgate-text)]">Ctrl+P</kbd>
              <span class="text-[var(--ellmgate-text-secondary)]">Open the command palette, then choose an agent</span>
            </div>
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-3 pt-3 border-t border-[var(--ellmgate-border)]">
            Managed personas are read-only in the TUI &mdash; users can only change the model, not the prompt or permissions. Changes made here are pushed to agents on the next config sync (typically within 60 seconds).
          </p>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { open = false }}>Got it</button></div>
  {/snippet}
</Sheet>
