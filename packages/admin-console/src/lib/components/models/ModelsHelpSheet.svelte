<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"

  let { open = $bindable(false) }: { open?: boolean } = $props()
</script>

<Sheet bind:open title="Configuring Models" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        The model catalog defines which LLM providers and models are available to agents. API keys configured here are encrypted at rest and distributed via enterprise config &mdash; developers cannot add their own providers or credentials in a managed environment.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Filter Bar</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">When models exist, a filter bar appears above the table. Search by provider or model ID, narrow by provider dropdown, and use <strong class="text-[var(--ellmgate-text)]">Clear</strong> to reset. The footer shows how many models match.</p>
      </div>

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
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Provider</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Canonical provider ID (e.g. <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">anthropic</code>, <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">openai</code>). Immutable after creation.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Model</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Provider model identifier (e.g. <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">claude-sonnet-4-5-20250929</code>).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">API Key</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  Authentication status badge: <span class="badge badge-green text-[10px]">Configured</span> (stored API key) or
                  <span class="badge badge-gray text-[10px]">Not set</span>. Stored keys are never returned to this page.
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Status</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Click to enable or disable. Disabled models are hidden from developer model pickers.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Pricing</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Effective input/output cost per million tokens, tagged <em>catalogue</em> (from the model catalogue), <em>override</em> (your own rates) or <em>unpriced</em> (no cost is recorded).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Allowed Roles</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Role restrictions, or &ldquo;All roles&rdquo; when unrestricted.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Options</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Count of admin-enforced model options (temperature, safety settings, etc.).</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Authentication Types</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2">
          <div><span class="badge badge-gray text-[10px]">API Key</span> Standard provider API key. Encrypted on save and distributed to agents.</div>
          <div><span class="badge badge-gray text-[10px]">Provider credentials</span> Azure, AWS Bedrock, Google Vertex, custom base URLs and local runtimes use their own provider-specific settings.</div>
          <div class="text-xs text-slate-400">Subscription OAuth sign-in (such as Claude Pro/Max or ChatGPT Plus/Pro) is not supported. A model saved with it is not offered to anyone until you enter a new API key and save; any key stored before is not used, even if a sibling model of the same provider has a key.</div>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Model Flags</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p><strong class="text-[var(--ellmgate-text)]">Fast model for lightweight tasks</strong> &mdash; marks one model for titles, summaries, and other lightweight calls. Only one model should be flagged.</p>
          <p><strong class="text-[var(--ellmgate-text)]">Reasoning-capable</strong> &mdash; enables the low/medium/high effort picker for reasoning models (e.g. deepseek-r1, qwen3). Leave off for non-reasoning models.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Supported Providers</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">
          Curated providers include Anthropic, OpenAI, Google AI, Google Vertex, AWS Bedrock, Azure, Ollama, Mistral, Cohere, xAI, Groq, DeepSeek, OpenRouter, Perplexity, Together AI, DeepInfra, Fireworks AI, Cerebras and Vercel AI Gateway. Use Custom (OpenAI-compatible) for other OpenAI-compatible endpoints.
        </p>
        <p class="text-xs text-slate-400">
          Use <strong class="text-[var(--ellmgate-text-secondary)]">Custom (OpenAI-compatible)</strong> for any other provider &mdash; set the provider ID and Base URL to its OpenAI-compatible endpoint.
        </p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Role Restrictions</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Leave role scope empty to make a model available to all users. Select specific roles to restrict access. Role-level model whitelists on the <a href="/roles" class="text-blue-600 dark:text-blue-400 hover:underline">Roles</a> page provide an additional layer &mdash; a user must both see the model here and be permitted by their role.
        </p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Pricing</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>Every model is priced automatically from the model catalogue (the stored models.dev snapshot, refreshed every six hours; a few embedding models use built-in rates). The editor shows the catalogue rates for input, output, cache read and cache write per million tokens. These rates drive usage costs, budgets and chargeback reporting.</p>
          <p>Tick <strong class="text-[var(--ellmgate-text)]">Override catalogue pricing</strong> to set your own rates, for example negotiated or private-deployment prices. Input and output are required; a blank cache rate uses the catalogue cache rate. Enter 0 to record a model as free. A model that is not in the catalogue records no cost unless you set an override.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Model Options</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Optional admin overrides for generation parameters (temperature, max tokens, top-p), response format, service tier, inference geography, and provider-specific safety settings. Empty fields use provider defaults. Values set here are enforced on all agents.
        </p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Security</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>API keys are encrypted at rest and never returned to this page after initial save. To update a key, click <strong class="text-[var(--ellmgate-text)]">Replace key</strong> when editing.</p>
          <p class="text-xs text-slate-400 pt-2 border-t border-[var(--ellmgate-border)]">
            Local model runtimes must require authentication. Put Ollama behind a reverse proxy with bearer token enforcement.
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
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Developer cannot see a model</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Check that the model is enabled and the developer&rsquo;s role is in the allowed roles list (or unrestricted).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Authentication failures</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Verify the API key is configured. For Bedrock, check the AWS region.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Changes not applied</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Model config syncs to agents on the next config poll (typically within seconds). No agent restart required.</td>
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
