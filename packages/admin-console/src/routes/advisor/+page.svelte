<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { AlertTriangle, CircleHelp, X } from "@lucide/svelte"
  import LicenseFeatureGate from "#lib/components/LicenseFeatureGate.svelte"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import { isFeatureLicensed } from "#lib/license-feature-ui.ts"
  import { AdvisorConfig as AdvisorConfigSchema } from "@vindcom/platform-core/schemas/advisor-config"

  type AdvisorSensitivity = "strict" | "balanced" | "permissive"
  type CheckCategory = "hallucinations" | "logic_errors" | "security_risks" | "destructive_ops"
  type SafeCommandCategory = "network_diagnostics" | "system_info" | "dev_tools" | "file_inspection" | "package_managers"

  interface AdvisorConfig {
    enabled: boolean
    sensitivity: AdvisorSensitivity
    checkCategories: CheckCategory[]
    safeCommandCategories: SafeCommandCategory[]
    model: string | null
    maxTokens: number
    highRiskTools: string[]
  }

  const CHECK_CATEGORY_INFO: Record<CheckCategory, { label: string; description: string }> = {
    hallucinations: { label: "Hallucinations", description: "Referencing files, variables, or APIs that don't exist in context" },
    logic_errors: { label: "Logic Errors", description: "Commands that will obviously fail or produce unintended results" },
    security_risks: { label: "Security Risks", description: "Sensitive data leakage, shell injection, or credential exposure" },
    destructive_ops: { label: "Destructive Ops", description: "rm -rf, DROP TABLE, force push, or other irreversible operations" },
  }

  const SAFE_CATEGORY_INFO: Record<SafeCommandCategory, { label: string; description: string }> = {
    network_diagnostics: { label: "Network Diagnostics", description: "ping, nslookup, dig, traceroute, netstat, ipconfig" },
    system_info: { label: "System Info", description: "hostname, whoami, uname, uptime, systeminfo, env" },
    dev_tools: { label: "Dev Tools", description: "git, node, bun, npm, cargo, go, python, tsc, eslint" },
    file_inspection: { label: "File Inspection", description: "cat, head, tail, wc, ls, dir, tree, df, du" },
    package_managers: { label: "Package Managers", description: "npm, pip, cargo, brew, apt — install and list operations" },
  }

  const SENSITIVITY_INFO: Record<AdvisorSensitivity, { label: string; description: string }> = {
    strict: { label: "Strict", description: "Flag anything potentially dangerous, even if risk is low. Best for regulated environments." },
    balanced: { label: "Balanced", description: "Only flag concrete, actionable concerns. Recommended for most teams." },
    permissive: { label: "Permissive", description: "Only flag obvious security risks and destructive mistakes. For trusted/security teams." },
  }

  const ALL_CHECK_CATEGORIES: CheckCategory[] = ["hallucinations", "logic_errors", "security_risks", "destructive_ops"]
  const ALL_SAFE_CATEGORIES: SafeCommandCategory[] = ["network_diagnostics", "system_info", "dev_tools", "file_inspection", "package_managers"]

  let config: AdvisorConfig = $state({
    enabled: true,
    sensitivity: "balanced",
    checkCategories: [...ALL_CHECK_CATEGORIES],
    safeCommandCategories: [...ALL_SAFE_CATEGORIES],
    model: null,
    maxTokens: 200,
    highRiskTools: [],
  })

  let loading = $state(true)
  let saving = $state(false)
  let showHelp = $state(false)
  let modelInput = $state("")
  let maxTokensInput = $state("200")
  let highRiskToolInput = $state("")
  let highRiskToolError = $state("")

  const DEFAULT_HIGH_RISK_TOOLS = AdvisorConfigSchema.DEFAULT_HIGH_RISK_TOOLS
  const MAX_EXTRA_HIGH_RISK_TOOLS = AdvisorConfigSchema.MAX_EXTRA_HIGH_RISK_TOOLS

  function applyLoadedConfig(data: AdvisorConfig) {
    config = { ...data, highRiskTools: data.highRiskTools ?? [] }
    modelInput = data.model ?? ""
    maxTokensInput = String(data.maxTokens ?? 200)
  }

  function addHighRiskTool() {
    const parsed = AdvisorConfigSchema.HighRiskToolName.safeParse(highRiskToolInput)
    if (!parsed.success) {
      highRiskToolError = parsed.error.issues[0]?.message ?? "Invalid tool name."
      return
    }
    const name = parsed.data
    const lowered = name.toLowerCase()
    if (DEFAULT_HIGH_RISK_TOOLS.some((tool) => tool === lowered)) {
      highRiskToolError = `${name} is already reviewed by default.`
      return
    }
    if (config.highRiskTools.some((tool) => tool.toLowerCase() === lowered)) {
      highRiskToolError = `${name} is already in the list.`
      return
    }
    if (config.highRiskTools.length >= MAX_EXTRA_HIGH_RISK_TOOLS) {
      highRiskToolError = `You can add up to ${MAX_EXTRA_HIGH_RISK_TOOLS} extra tool names.`
      return
    }
    config = { ...config, highRiskTools: [...config.highRiskTools, name] }
    highRiskToolInput = ""
    highRiskToolError = ""
  }

  function removeHighRiskTool(name: string) {
    config = { ...config, highRiskTools: config.highRiskTools.filter((tool) => tool !== name) }
  }

  function handleHighRiskToolKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault()
      addHighRiskTool()
    }
  }

  onMount(async () => {
    if (!isFeatureLicensed((page.data.licenseFeatureAccess?.advisor ?? "needs_enterprise") as FeatureAccess)) {
      loading = false
      return
    }
    try {
      const response = await consoleFetch("/api/v1/advisor-config")
      if (response.ok) {
        const data = await response.json()
        if (data.data) {
          applyLoadedConfig(data.data)
        }
      }
    } catch {
      addToast("Failed to load advisor configuration.", "error")
    } finally {
      loading = false
    }
  })

  async function handleSave() {
    saving = true
    try {
      const maxTokens = parseInt(maxTokensInput.trim() || "200", 10)
      if (isNaN(maxTokens) || maxTokens < 50 || maxTokens > 1000) {
        addToast("Max tokens must be between 50 and 1000.", "error")
        saving = false
        return
      }
      const body = {
        enabled: config.enabled,
        sensitivity: config.sensitivity,
        checkCategories: config.checkCategories,
        safeCommandCategories: config.safeCommandCategories,
        model: modelInput.trim() || null,
        maxTokens,
        highRiskTools: config.highRiskTools,
      }
      const response = await consoleFetch("/api/v1/advisor-config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (response.ok) {
        const data = await response.json()
        applyLoadedConfig(data.data)
        addToast("Advisor configuration saved.")
      } else {
        const err = await response.json().catch(() => null)
        addToast(errorMessageOf(err, "Failed to save configuration."), "error")
      }
    } catch {
      addToast("Failed to save configuration.", "error")
    } finally {
      saving = false
    }
  }

  function toggleCheckCategory(cat: CheckCategory) {
    const cats = config.checkCategories.includes(cat)
      ? config.checkCategories.filter((c) => c !== cat)
      : [...config.checkCategories, cat]
    config = { ...config, checkCategories: cats }
  }

  function toggleSafeCategory(cat: SafeCommandCategory) {
    const cats = config.safeCommandCategories.includes(cat)
      ? config.safeCommandCategories.filter((c) => c !== cat)
      : [...config.safeCommandCategories, cat]
    config = { ...config, safeCommandCategories: cats }
  }
  const advisorAccess = $derived((page.data.licenseFeatureAccess?.advisor ?? "needs_enterprise") as FeatureAccess)
</script>

<svelte:head>
  <title>Advisor - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<LicenseFeatureGate access={advisorAccess} featureLabel="Advisor">
<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Advisor</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Configure the pre-execution safety gate that reviews high-risk tool calls before agents execute them.</p>
    </div>
    <div class="flex items-center gap-2">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure advisor">
        <CircleHelp class="h-4 w-4" />
      </button>
    </div>
  </div>

  {#if loading}
    <PanelSkeleton />
  {:else}
    <div class="card p-6">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Advisor Safety Gate</h2>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">When enabled, a secondary LLM reviews high-risk tool calls (bash, write, edit, delete) before execution.</p>
        </div>
        <button
          class="toggle {config.enabled ? 'toggle-on' : 'toggle-off'}"
          aria-label="Toggle advisor"
          onclick={() => { config = { ...config, enabled: !config.enabled } }}
        >
          <span class="toggle-dot {config.enabled ? 'translate-x-6' : 'translate-x-1'}"></span>
        </button>
      </div>
    </div>

    {#if AdvisorConfigSchema.inactiveWithoutModel({ enabled: config.enabled, model: modelInput.trim() || null })}
      <div class="alert alert-warning" role="alert" data-testid="advisor-inactive-without-model">
        <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
        <p>The Advisor is inactive until an advisor model is set. Until then it reviews no tool calls, and the normal approval rules decide them.</p>
      </div>
    {/if}

    {#if config.enabled}
      <div class="card p-6 space-y-4">
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Sensitivity</h2>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">Controls how aggressively the advisor flags potential issues.</p>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
          {#each (["strict", "balanced", "permissive"] as const) as level}
            {@const info = SENSITIVITY_INFO[level]}
            <button
              class="relative rounded-lg border-2 p-4 text-left transition-colors {config.sensitivity === level ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]' : 'border-[var(--ellmgate-border)] hover:border-[color-mix(in_srgb,var(--ellmgate-text)_30%,var(--ellmgate-border))]'}"
              onclick={() => { config = { ...config, sensitivity: level } }}
            >
              <div class="text-sm font-medium text-[var(--ellmgate-text)]">{info.label}</div>
              <div class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">{info.description}</div>
              {#if level === "balanced"}
                <span class="absolute top-2 right-2 text-[10px] font-medium text-[var(--ellmgate-info)]">Recommended</span>
              {/if}
            </button>
          {/each}
        </div>
      </div>

      <div class="card p-6 space-y-4">
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Check Categories</h2>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">Choose which types of issues the advisor evaluates. Disabled categories are skipped entirely.</p>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          {#each ALL_CHECK_CATEGORIES as cat}
            {@const info = CHECK_CATEGORY_INFO[cat]}
            {@const enabled = config.checkCategories.includes(cat)}
            <button
              class="flex items-start gap-3 rounded-lg border p-4 text-left transition-colors {enabled ? 'border-[color-mix(in_srgb,var(--ellmgate-primary)_40%,transparent)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]' : 'border-[var(--ellmgate-border)] opacity-60'}"
              onclick={() => toggleCheckCategory(cat)}
            >
              <div class="mt-0.5 flex h-5 w-5 items-center justify-center rounded border {enabled ? 'bg-[var(--ellmgate-primary)] border-[var(--ellmgate-primary)] text-[var(--ellmgate-primary-foreground)]' : 'border-[var(--ellmgate-border)]'}">
                {#if enabled}
                  <svg class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
                {/if}
              </div>
              <div class="flex-1 min-w-0">
                <div class="text-sm font-medium text-[var(--ellmgate-text)]">{info.label}</div>
                <div class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">{info.description}</div>
              </div>
            </button>
          {/each}
        </div>
      </div>

      <div class="card p-6 space-y-4">
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Safe Command Bypass</h2>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">Commands in enabled categories skip advisor review entirely. Disabling a category means those commands will be reviewed.</p>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          {#each ALL_SAFE_CATEGORIES as cat}
            {@const info = SAFE_CATEGORY_INFO[cat]}
            {@const enabled = config.safeCommandCategories.includes(cat)}
            <button
              class="flex items-start gap-3 rounded-lg border p-4 text-left transition-colors {enabled ? 'border-[color-mix(in_srgb,var(--ellmgate-success)_40%,transparent)] bg-[color-mix(in_srgb,var(--ellmgate-success)_6%,transparent)]' : 'border-[var(--ellmgate-border)] opacity-60'}"
              onclick={() => toggleSafeCategory(cat)}
            >
              <div class="mt-0.5 flex h-5 w-5 items-center justify-center rounded border {enabled ? 'bg-[var(--ellmgate-success)] border-[var(--ellmgate-success)] text-[var(--ellmgate-primary-foreground)]' : 'border-[var(--ellmgate-border)]'}">
                {#if enabled}
                  <svg class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
                {/if}
              </div>
              <div class="flex-1 min-w-0">
                <div class="text-sm font-medium text-[var(--ellmgate-text)]">{info.label}</div>
                <div class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">{info.description}</div>
              </div>
            </button>
          {/each}
        </div>
      </div>

      <div class="card p-6 space-y-4">
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Extra High-Risk Tools</h2>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">Add tool names (for example an MCP tool) that the advisor should also review. The default high-risk tools always apply and cannot be removed; this list only adds to them. Names match case-insensitively, up to {MAX_EXTRA_HIGH_RISK_TOOLS} entries.</p>
        </div>
        <div>
          <div class="text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-2">Always reviewed</div>
          <div class="flex flex-wrap gap-2">
            {#each DEFAULT_HIGH_RISK_TOOLS as tool}
              <span class="badge font-mono text-xs">{tool}</span>
            {/each}
          </div>
        </div>
        <div>
          <label class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1" for="advisor-high-risk-tool">Add a tool name</label>
          <div class="flex gap-2">
            <input
              id="advisor-high-risk-tool"
              type="text"
              class="input w-full font-mono"
              placeholder="e.g. deploy_production"
              maxlength="128"
              aria-invalid={highRiskToolError ? "true" : undefined}
              aria-describedby="advisor-high-risk-tool-hint"
              bind:value={highRiskToolInput}
              oninput={() => { highRiskToolError = "" }}
              onkeydown={handleHighRiskToolKeydown}
            />
            <button class="btn-secondary" onclick={addHighRiskTool} disabled={!highRiskToolInput.trim() || config.highRiskTools.length >= MAX_EXTRA_HIGH_RISK_TOOLS}>Add</button>
          </div>
          {#if highRiskToolError}
            <p class="mt-1 text-xs text-[var(--destructive)]" role="alert">{highRiskToolError}</p>
          {:else}
            <p id="advisor-high-risk-tool-hint" class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Letters, digits, '_', '.', ':' and '-' only. {config.highRiskTools.length} of {MAX_EXTRA_HIGH_RISK_TOOLS} used.</p>
          {/if}
        </div>
        {#if config.highRiskTools.length > 0}
          <ul class="flex flex-wrap gap-2" aria-label="Extra high-risk tools">
            {#each config.highRiskTools as tool (tool)}
              <li class="badge inline-flex items-center gap-1 font-mono text-xs">
                {tool}
                <button class="icon-btn h-4 w-4" aria-label={`Remove ${tool}`} onclick={() => removeHighRiskTool(tool)}>
                  <X class="h-3 w-3" />
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>

      <div class="card p-6 space-y-4">
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Advanced</h2>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1" for="advisor-model">Advisor model</label>
            <input
              id="advisor-model"
              type="text"
              class="input w-full"
              placeholder="e.g. anthropic/claude-haiku-4-5"
              bind:value={modelInput}
            />
            <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Required for reviews, as provider/model. With no model the Advisor reviews nothing and the normal approval rules apply.</p>
          </div>
          <div>
            <label class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1" for="advisor-tokens">Max Output Tokens</label>
            <input
              id="advisor-tokens"
              type="number"
              class="input w-full"
              min="50"
              max="1000"
              bind:value={maxTokensInput}
            />
            <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Token limit for advisor responses (50-1000). Lower = faster + cheaper.</p>
          </div>
        </div>
      </div>
    {/if}

    <div class="flex justify-end">
      <button class="btn-primary" onclick={handleSave} disabled={saving}>
        {saving ? "Saving..." : "Save Configuration"}
      </button>
    </div>
  {/if}
</div>
</LicenseFeatureGate>

<Sheet bind:open={showHelp} title="How the Advisor Works" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 text-sm text-[var(--ellmgate-text-secondary)] space-y-6">
      <p>The Advisor is a <strong class="text-[var(--ellmgate-text)]">pre-execution safety gate</strong>. Before the agent executes a high-risk tool call (bash commands, file writes, edits, deletes), a lightweight LLM review catches mistakes before they happen. Requires an <strong class="text-[var(--ellmgate-text)]">Enterprise license</strong>.</p>

      <div>
        <h3 class="text-sm font-semibold text-[var(--ellmgate-text)] mb-2">Advisor Safety Gate</h3>
        <p>Master toggle at the top of the page. When disabled, no advisor checks run regardless of other settings. Save Configuration persists all changes to <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">/api/v1/advisor-config</code>.</p>
      </div>

      <div>
        <h3 class="text-sm font-semibold text-[var(--ellmgate-text)] mb-2">Sensitivity Levels</h3>
        <ul class="list-disc pl-5 space-y-1">
          <li><strong>Strict</strong> &mdash; flags anything potentially dangerous, even low-risk operations. Best for regulated or compliance-heavy environments.</li>
          <li><strong>Balanced</strong> &mdash; only flags concrete, actionable concerns. Recommended for most teams.</li>
          <li><strong>Permissive</strong> &mdash; only intervenes for obvious mistakes or blatant security risks. Ideal for security teams or trusted developers who run pentest tools.</li>
        </ul>
      </div>

      <div>
        <h3 class="text-sm font-semibold text-[var(--ellmgate-text)] mb-2">Check Categories</h3>
        <p class="mb-2">Toggle which issue types the advisor evaluates. Disabled categories are skipped entirely:</p>
        <ul class="list-disc pl-5 space-y-1">
          <li><strong>Hallucinations</strong> &mdash; references to files, variables, or APIs not in context</li>
          <li><strong>Logic Errors</strong> &mdash; commands that will obviously fail or produce unintended results</li>
          <li><strong>Security Risks</strong> &mdash; sensitive data leakage, shell injection, or credential exposure</li>
          <li><strong>Destructive Ops</strong> &mdash; irreversible operations such as <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">rm -rf</code>, DROP TABLE, or force push</li>
        </ul>
      </div>

      <div>
        <h3 class="text-sm font-semibold text-[var(--ellmgate-text)] mb-2">Role-Aware Overrides</h3>
        <p>Sensitivity can be overridden per role with the <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">advisorPolicy</code> field of the Roles API (<code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">POST</code> or <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">PATCH /api/v1/roles</code>), not the Policies page or the role editor. Only a Global Administrator can set it, and the gateway applies it to each request from a person or integration key holding the role. For example, cybersecurity roles can use <em>permissive</em> while developers stay on <em>balanced</em>. When a user has multiple roles, the most permissive level wins.</p>
      </div>

      <div>
        <h3 class="text-sm font-semibold text-[var(--ellmgate-text)] mb-2">Safe Command Bypass</h3>
        <p>Commands in enabled safe categories skip advisor review entirely. This prevents false positives on read-only diagnostic commands (like <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">hostname</code>, <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">git status</code>, <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">ping</code>) that the advisor LLM sometimes incorrectly flags. Categories include network diagnostics, system info, dev tools, file inspection, and package managers.</p>
      </div>

      <div>
        <h3 class="text-sm font-semibold text-[var(--ellmgate-text)] mb-2">Extra High-Risk Tools</h3>
        <p>The advisor always reviews its built-in high-risk tools ({DEFAULT_HIGH_RISK_TOOLS.join(", ")}). These defaults always apply and cannot be turned off here. Add further tool names, such as MCP tools that change production systems, and the gateway reviews them too. Names are matched case-insensitively, duplicates are removed, and up to {MAX_EXTRA_HIGH_RISK_TOOLS} names are allowed. Changes are recorded in the audit trail.</p>
      </div>

      <div>
        <h3 class="text-sm font-semibold text-[var(--ellmgate-text)] mb-2">Advanced</h3>
        <ul class="list-disc pl-5 space-y-1">
          <li><strong>Advisor model</strong>: the provider/model ID the Advisor reviews with (e.g. <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] px-1 py-0.5 rounded font-mono">anthropic/claude-haiku-4-5</code>). The Advisor is inactive until it is set: with no model it reviews nothing and the normal approval rules apply.</li>
          <li><strong>Max Output Tokens</strong> &mdash; token limit for advisor responses (50&ndash;1000). Lower values are faster and cheaper.</li>
        </ul>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
