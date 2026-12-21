<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"

  let { open = $bindable(false) }: { open?: boolean } = $props()

  const cell = "px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top"
  const headCell = "px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top"
  const panel = "bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]"

  const scopes: ReadonlyArray<{ chip: string; apps: string }> = [
    { chip: "All apps", apps: "The desktop app, terminal, VS Code, web app and console assistant." },
    { chip: "Desktop, terminal, VS Code", apps: "Apps that run on people's own computers." },
    { chip: "Web app", apps: "Conversations held on the server through the gateway." },
  ]
</script>

<Sheet bind:open title="Context and sessions" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Every model can only read a certain amount of conversation at once, called its context window. These settings decide what
        happens when a conversation gets close to that limit, how long conversations are kept afterwards, and whether agents may
        remember facts about a project.
      </p>

      <div>
        <h3 class="font-semibold mb-3">Where each setting applies</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              {#each scopes as scope (scope.chip)}
                <tr>
                  <td class="{headCell} w-[220px]"><span class="badge badge-blue whitespace-nowrap">{scope.chip}</span></td>
                  <td class={cell}>{scope.apps}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-3">Saving</h3>
        <div class={panel}>
          <p>
            <strong class="text-[var(--ellmgate-text)]">Compaction</strong> and
            <strong class="text-[var(--ellmgate-text)]">Session lifecycle</strong> save together with Save settings.
            <strong class="text-[var(--ellmgate-text)]">Workspace memory</strong> has its own save button.
          </p>
          <p>In the section menu an amber dot marks unsaved changes and a red dot marks a setting to fix. Agents fetch their configuration again straight after a save.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-3">Deleting conversations</h3>
        <div class={panel}>
          <p>
            Both retention settings are off until you enter a number of days. Turning on web app deletion, or shortening it, asks you
            to confirm first: conversations not used for that long are deleted for everyone, including their shared links, within
            about an hour, and cannot be recovered.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-3">What people see</h3>
        <div class={panel}>
          <p>
            When a conversation is too long for the model, people see a clear message asking them to compact it or start a new
            session, rather than an error from the provider. After a compaction every app shows "Earlier messages were summarised to
            make room."
          </p>
          <p class="text-xs pt-2 border-t border-[var(--ellmgate-border)]">
            The custom system prompt setting has been removed. Repository instruction files such as AGENTS.md always load.
          </p>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { open = false }}>Got it</button></div>
  {/snippet}
</Sheet>
