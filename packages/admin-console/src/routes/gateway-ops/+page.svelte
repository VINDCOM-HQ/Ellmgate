<script lang="ts">
  import PageHeader from "#lib/components/PageHeader.svelte"
  import StatCard from "#lib/components/StatCard.svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import FilterToggle from "#lib/components/filters/FilterToggle.svelte"
  import {
    GATEWAY_OPS_CAPABILITY_PANEL,
    GATEWAY_OPS_CE_COPY,
    GATEWAY_OPS_COVERAGE_PANEL,
    GATEWAY_OPS_USAGE_DEEP_LINK,
    formatGatewayOpsPresenceValue,
    gatewayOpsEmptyStateDetail,
    gatewayOpsFilteredEmptyDetail,
    gatewayOpsPresenceKind,
    gatewayOpsReadinessAvailable,
    gatewayOpsSoftStateGuidance,
    gatewayOpsStatusMessage,
    sanitizeGatewayOpsBreakdownKey,
  } from "#lib/utils/gateway-ops-display.ts"
  import { buildGatewayOpsMetricsStatus } from "#lib/utils/gateway-ops-metrics-status.ts"
  import type { PageData } from "./$types"

  let { data }: { data: PageData } = $props()

  const aggregate = $derived(data.aggregate)
  const summary = $derived(aggregate.summary)
  const metricsStatus = $derived(buildGatewayOpsMetricsStatus(aggregate))
  const appliedFilters = $derived(data.appliedFilters)
  const filterOptions = $derived(data.filterOptions)
  const hasActiveFilters = $derived(data.hasActiveFilters)
  const showKpis = $derived(
    (aggregate.status === "ok" || aggregate.status === "partial") && summary !== undefined,
  )
  const showSoftEmpty = $derived(
    aggregate.status === "empty" ||
      aggregate.status === "denied_or_invalid_scope" ||
      aggregate.status === "unavailable" ||
      aggregate.status === "failed_soft",
  )
  const softStateAlertClass = $derived(
    aggregate.status === "denied_or_invalid_scope" && aggregate.reasonCode === "invalid_query"
      ? "alert-warning"
      : aggregate.status === "denied_or_invalid_scope" || aggregate.status === "failed_soft"
        ? "alert-error"
        : aggregate.status === "unavailable"
          ? "alert-warning"
          : "",
  )
  const softGuidance = $derived(
    gatewayOpsSoftStateGuidance(aggregate.status, hasActiveFilters, aggregate.reasonCode),
  )
  const fromValue = $derived(
    appliedFilters.find((f) => f.key === "from")?.value.slice(0, 10) ??
      summary?.effectiveFrom?.slice(0, 10) ??
      "",
  )
  const toValue = $derived(
    appliedFilters.find((f) => f.key === "to")?.value.slice(0, 10) ??
      summary?.effectiveTo?.slice(0, 10) ??
      "",
  )
  const selectedSource = $derived(appliedFilters.find((f) => f.key === "sourceSurface")?.value ?? "")
  const selectedProvider = $derived(appliedFilters.find((f) => f.key === "provider")?.value ?? "")
  const selectedModel = $derived(appliedFilters.find((f) => f.key === "model")?.value ?? "")
  const selectedOutcome = $derived(appliedFilters.find((f) => f.key === "outcome")?.value ?? "")
  const selectedErrorClass = $derived(appliedFilters.find((f) => f.key === "errorClass")?.value ?? "")
  const selectedFingerprint = $derived(
    appliedFilters.find((f) => f.key === "integrationKeyFingerprint")?.value ?? "",
  )
  const includeRedactedCounts = $derived(
    appliedFilters.find((f) => f.key === "includeRedactedCounts")?.value === "true" ||
      appliedFilters.find((f) => f.key === "includeRedactedCounts")?.value === "1",
  )
  let sourceDraft = $derived(selectedSource)
  let providerDraft = $derived(selectedProvider)
  let modelDraft = $derived(selectedModel)
  let outcomeDraft = $derived(selectedOutcome)
  let errorClassDraft = $derived(selectedErrorClass)
  let fingerprintDraft = $derived(selectedFingerprint)
  let redactedDraft = $derived(includeRedactedCounts)

  function menuOptions(
    anyLabel: string,
    options: readonly string[],
    selected: string,
  ): ReadonlyArray<{ value: string; label: string }> {
    const unlisted = selected && !options.includes(selected) ? [{ value: selected, label: sanitizeGatewayOpsBreakdownKey(selected) }] : []
    return [{ value: "", label: anyLabel }, ...unlisted, ...options.map((option) => ({ value: option, label: option }))]
  }

  const sourceOptions = $derived(menuOptions("Any source", filterOptions.sourceSurface, selectedSource))
  const providerOptions = $derived(menuOptions("Any provider", filterOptions.provider, selectedProvider))
  const modelOptions = $derived(menuOptions("Any model", filterOptions.model, selectedModel))
  const outcomeOptions = $derived(menuOptions("Any outcome", filterOptions.outcome, selectedOutcome))
  const errorClassOptions = $derived(menuOptions("Any error class", filterOptions.errorClass, selectedErrorClass))
  const fingerprintOptions = $derived(
    menuOptions("Any fingerprint", filterOptions.integrationKeyFingerprint, selectedFingerprint),
  )
  const providerAvailable = $derived(filterOptions.provider.length > 0 || selectedProvider !== "")
  const modelAvailable = $derived(filterOptions.model.length > 0 || selectedModel !== "")
  const fingerprintAvailable = $derived(
    filterOptions.integrationKeyFingerprint.length > 0 || selectedFingerprint !== "",
  )
  const emptyDetail = $derived(
    aggregate.status === "empty"
      ? gatewayOpsFilteredEmptyDetail(hasActiveFilters)
      : gatewayOpsEmptyStateDetail(aggregate.status, aggregate.reasonCode),
  )
  const showFailoverReadiness = $derived(
    summary !== undefined && gatewayOpsReadinessAvailable(summary.failoverUsedCount),
  )
  const showCacheReadiness = $derived(
    summary !== undefined && gatewayOpsReadinessAvailable(summary.cacheHitCount),
  )

  const primaryBreakdowns = $derived(
    summary
      ? [
          { title: "Outcome breakdown", rows: summary.outcomeBreakdown ?? [], keyLabel: "Outcome" },
          { title: "Provider breakdown", rows: summary.providerBreakdown ?? [], keyLabel: "Provider" },
          { title: "Model breakdown", rows: summary.modelBreakdown ?? [], keyLabel: "Model" },
          {
            title: "Error class breakdown",
            rows: summary.errorClassBreakdown ?? [],
            keyLabel: "Error class",
          },
        ]
      : [],
  )
  const secondaryBreakdowns = $derived(
    summary
      ? [
          {
            title: "Integration-key fingerprint",
            rows: summary.integrationKeyFingerprintBreakdown ?? [],
            keyLabel: "Fingerprint",
          },
        ]
      : [],
  )
</script>

<svelte:head>
  <title>Gateway Ops · Ellmgate Admin Console</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="Gateway Ops"
    description="Retention-limited aggregate view of gateway request activity. Use it alongside Usage & Limits; raw request logs are not shown."
  >
    {#snippet actions()}
      <a
        href={GATEWAY_OPS_USAGE_DEEP_LINK}
        class="btn-ghost"
        data-testid="gateway-ops-usage-deep-link"
      >
        Open Usage & Limits
      </a>
    {/snippet}
  </PageHeader>

  <aside
    class="card space-y-4 p-4"
    role="region"
    aria-labelledby="gateway-ops-capability-title"
    data-testid="gateway-ops-capability-status"
  >
    <div class="flex flex-wrap items-center gap-2">
      <h2 id="gateway-ops-capability-title" class="text-sm font-medium text-[var(--ellmgate-text)]">
        {GATEWAY_OPS_CAPABILITY_PANEL.title}
      </h2>
      <Badge variant="amber">{GATEWAY_OPS_CAPABILITY_PANEL.badge}</Badge>
    </div>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{GATEWAY_OPS_CAPABILITY_PANEL.heading}</p>
    <ul class="space-y-3">
      {#each GATEWAY_OPS_CAPABILITY_PANEL.inventory as capability}
        <li
          class="rounded-md border border-[var(--border)] px-3 py-2"
          data-testid={`gateway-ops-capability-${capability.id}`}
          data-posture={capability.posture}
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-medium text-[var(--ellmgate-text)]">{capability.label}</span>
            <Badge variant="amber">{capability.posture}</Badge>
            {#if capability.companionHref && capability.companionLabel}
              <a
                href={capability.companionHref}
                class="text-xs underline underline-offset-2 text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]"
                data-testid={`gateway-ops-capability-link-${capability.id}`}
              >
                {capability.companionLabel}
              </a>
            {/if}
          </div>
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">{capability.detail}</p>
        </li>
      {/each}
    </ul>
    <p class="border-t border-[var(--border)] pt-3 text-sm text-[var(--ellmgate-text-secondary)]" data-testid="gateway-ops-what-this-does-not-prove">
      {GATEWAY_OPS_CAPABILITY_PANEL.whatThisDoesNotProve}
    </p>
  </aside>

  <aside
    class="alert-warning space-y-4"
    role="status"
    aria-labelledby="gateway-ops-coverage-title"
    data-testid="gateway-ops-incompleteness"
    data-coverage-panel="true"
  >
    <div class="flex flex-wrap items-center gap-2">
      <h2 id="gateway-ops-coverage-title" class="text-sm font-medium text-[var(--ellmgate-text)]">
        {GATEWAY_OPS_COVERAGE_PANEL.title}
      </h2>
      <Badge variant="amber">{GATEWAY_OPS_COVERAGE_PANEL.badge}</Badge>
    </div>

    <div class="grid gap-4 lg:grid-cols-2">
      <section aria-labelledby="gateway-ops-logged-surfaces-heading" data-testid="gateway-ops-logged-surfaces">
        <h3
          id="gateway-ops-logged-surfaces-heading"
          class="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--ellmgate-text-secondary)]"
        >
          {GATEWAY_OPS_COVERAGE_PANEL.loggedHeading}
        </h3>
        <ul class="space-y-1.5 text-sm text-[var(--ellmgate-text)]">
          {#each GATEWAY_OPS_COVERAGE_PANEL.loggedSurfaces as surface, index}
            <li class="font-mono text-xs" data-testid={`gateway-ops-logged-surface-${GATEWAY_OPS_COVERAGE_PANEL.loggedSurfaceIds[index]}`}>
              {surface}
            </li>
          {/each}
        </ul>
      </section>

      <section aria-labelledby="gateway-ops-open-gaps-heading" data-testid="gateway-ops-open-gaps">
        <h3
          id="gateway-ops-open-gaps-heading"
          class="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--ellmgate-text-secondary)]"
        >
          {GATEWAY_OPS_COVERAGE_PANEL.gapsHeading}
        </h3>
        <ul class="space-y-2 text-sm text-[var(--ellmgate-text)]">
          {#each GATEWAY_OPS_COVERAGE_PANEL.openGaps as gap}
            <li data-testid={`gateway-ops-open-gap-${gap.id}`}>
              <span class="font-medium">{gap.label}</span>
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]">{gap.detail}</span>
            </li>
          {/each}
        </ul>
        <h3 class="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">
          {GATEWAY_OPS_COVERAGE_PANEL.outOfScopeHeading}
        </h3>
        <ul class="space-y-2 text-sm text-[var(--ellmgate-text)]">
          {#each GATEWAY_OPS_COVERAGE_PANEL.outOfCeScopeGaps as gap}
            <li data-testid={`gateway-ops-out-of-scope-${gap.id}`}>
              <span class="font-medium">{gap.label}</span>
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]">{gap.detail}</span>
            </li>
          {/each}
        </ul>
      </section>
    </div>

    <div class="space-y-1 border-t border-[var(--border)] pt-3 text-sm text-[var(--ellmgate-text-secondary)]">
      <p data-testid="gateway-ops-raw-logs-unavailable">{GATEWAY_OPS_COVERAGE_PANEL.rawLogsUnavailable}</p>
      <p data-testid="gateway-ops-mcp-allowlist-partial">{GATEWAY_OPS_COVERAGE_PANEL.mcpAllowlistPartial}</p>
      <p data-testid="gateway-ops-budget-governance-partial">{GATEWAY_OPS_COVERAGE_PANEL.budgetGovernancePartial}</p>
      <p data-testid="gateway-ops-exact-cache-partial">{GATEWAY_OPS_COVERAGE_PANEL.exactCachePartial}</p>
      <p data-testid="gateway-ops-ce-guardrail-partial">{GATEWAY_OPS_COVERAGE_PANEL.ceGuardrailPartial}</p>
      <p data-testid="gateway-ops-failover-partial">{GATEWAY_OPS_COVERAGE_PANEL.failoverPartial}</p>
      <p data-testid="gateway-ops-proof-harness-partial">{GATEWAY_OPS_COVERAGE_PANEL.proofHarnessPartial}</p>
      <p data-testid="gateway-ops-provider-capability-partial">{GATEWAY_OPS_COVERAGE_PANEL.providerCapabilityPartial}</p>
      <p data-testid="gateway-ops-coverage-honesty-aligned">{GATEWAY_OPS_COVERAGE_PANEL.coverageHonestyAligned}</p>
      <p data-testid="gateway-ops-seeded-aggregate-truth-partial">{GATEWAY_OPS_COVERAGE_PANEL.seededAggregateTruthPartial}</p>
      <p data-testid="gateway-ops-usage-separate">{GATEWAY_OPS_COVERAGE_PANEL.usageSeparate}</p>
      <p>{GATEWAY_OPS_COVERAGE_PANEL.notFullObservability}</p>
    </div>
  </aside>

  <form method="GET" class="space-y-2" aria-label="Gateway Ops filters" data-testid="gateway-ops-filters">
    <FilterBar>
      {#snippet filters()}
        <div class="flex items-center gap-1.5">
          <label for="gateway-ops-from" class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">From</label>
          <input id="gateway-ops-from" type="date" name="from" value={fromValue} class="input-field h-9 w-auto py-0" />
        </div>
        <div class="flex items-center gap-1.5">
          <label for="gateway-ops-to" class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">To</label>
          <input id="gateway-ops-to" type="date" name="to" value={toValue} class="input-field h-9 w-auto py-0" />
        </div>
        <FilterMenu label="Source" bind:value={sourceDraft} options={sourceOptions} defaultValue="" />
        <input type="hidden" name="sourceSurface" value={sourceDraft} />
        <FilterMenu
          label="Provider"
          bind:value={providerDraft}
          options={providerOptions}
          defaultValue=""
          searchable={providerOptions.length > 7}
        />
        {#if providerAvailable}
          <input type="hidden" name="provider" value={providerDraft} />
        {/if}
        <FilterMenu
          label="Model"
          bind:value={modelDraft}
          options={modelOptions}
          defaultValue=""
          searchable={modelOptions.length > 7}
        />
        {#if modelAvailable}
          <input type="hidden" name="model" value={modelDraft} />
        {/if}
        <FilterMenu label="Outcome" bind:value={outcomeDraft} options={outcomeOptions} defaultValue="" />
        <input type="hidden" name="outcome" value={outcomeDraft} />
        <FilterMenu label="Error class" bind:value={errorClassDraft} options={errorClassOptions} defaultValue="" />
        <input type="hidden" name="errorClass" value={errorClassDraft} />
        <FilterMenu
          label="Key fingerprint"
          bind:value={fingerprintDraft}
          options={fingerprintOptions}
          defaultValue=""
          searchable={fingerprintOptions.length > 7}
        />
        {#if fingerprintAvailable}
          <input type="hidden" name="integrationKeyFingerprint" value={fingerprintDraft} />
        {/if}
        <FilterToggle label="Include redacted counts" bind:pressed={redactedDraft} />
        {#if redactedDraft}
          <input type="hidden" name="includeRedactedCounts" value="true" />
        {/if}
      {/snippet}
      {#snippet sort()}
        {#if hasActiveFilters}
          <a href={data.clearFiltersHref} class="btn-ghost h-9 py-0" data-testid="gateway-ops-filters-clear">
            Clear filters ({appliedFilters.length})
          </a>
        {/if}
        <button type="submit" class="btn-primary h-9 py-0" data-testid="gateway-ops-filters-apply">Apply filters</button>
      {/snippet}
    </FilterBar>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Fingerprint filter uses safe fingerprint refs only — never full integration keys.
      Failover and cache status are not filterable yet.
    </p>
  </form>

  {#if appliedFilters.length > 0}
    <div
      class="flex flex-wrap items-center gap-2"
      aria-label="Applied Gateway Ops filters"
      data-testid="gateway-ops-filter-chips"
    >
      <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Applied:</span>
      {#each appliedFilters as filter}
        <a
          href={filter.removeHref}
          class="inline-flex items-center gap-1"
          data-testid={`gateway-ops-filter-chip-${filter.key}`}
        >
          <Badge variant="blue">
            {filter.label}
            <span aria-hidden="true" class="ml-1">×</span>
          </Badge>
          <span class="sr-only">Remove {filter.key} filter</span>
        </a>
      {/each}
    </div>
  {/if}

  {#if showSoftEmpty}
    <div
      class={softStateAlertClass ? softStateAlertClass : "card"}
      role="status"
      data-testid="gateway-ops-soft-state"
      data-status={aggregate.status}
    >
      {#if aggregate.status === "denied_or_invalid_scope" && aggregate.reasonCode === "invalid_query"}
        <div class="mb-2">
          <Badge variant="amber">Invalid filters</Badge>
        </div>
      {:else if aggregate.status === "denied_or_invalid_scope"}
        <div class="mb-2">
          <Badge variant="red">Access denied</Badge>
        </div>
      {:else if aggregate.status === "unavailable"}
        <div class="mb-2">
          <Badge variant="amber">Unavailable</Badge>
        </div>
      {:else if aggregate.status === "failed_soft"}
        <div class="mb-2">
          <Badge variant="red">Query failed</Badge>
        </div>
      {:else if aggregate.status === "empty" && hasActiveFilters}
        <div class="mb-2">
          <Badge variant="gray">No matches</Badge>
        </div>
      {/if}
      <EmptyState title={gatewayOpsStatusMessage(aggregate.status, aggregate.reasonCode)} message={emptyDetail}>
        <div class="mx-auto mt-3 max-w-xl space-y-2 text-left text-sm text-[var(--ellmgate-text-secondary)]">
          <p data-testid="gateway-ops-soft-what"><span class="font-medium text-[var(--ellmgate-text)]">What happened:</span> {softGuidance.whatHappened}</p>
          <p data-testid="gateway-ops-soft-safe"><span class="font-medium text-[var(--ellmgate-text)]">Safe to infer:</span> {softGuidance.safeToInfer}</p>
          <p data-testid="gateway-ops-soft-next"><span class="font-medium text-[var(--ellmgate-text)]">Next:</span> {softGuidance.nextAction}</p>
        </div>
        <div class="mt-4 flex flex-wrap items-center justify-center gap-3">
          {#if hasActiveFilters}
            <a href={data.clearFiltersHref} class="btn-ghost" data-testid="gateway-ops-filters-clear-empty">
              Clear filters
            </a>
          {/if}
          <a
            href={GATEWAY_OPS_USAGE_DEEP_LINK}
            class="text-sm text-[var(--primary)] underline"
            data-testid="gateway-ops-usage-deep-link-empty"
          >
            Open Usage & Limits
          </a>
        </div>
      </EmptyState>
    </div>
  {:else if aggregate.status === "partial"}
    <div class="alert-warning space-y-2" role="status" data-testid="gateway-ops-partial">
      <div class="flex flex-wrap items-center gap-2">
        <Badge variant="amber">Partial series</Badge>
        <p class="text-sm text-[var(--ellmgate-text)]">{gatewayOpsStatusMessage("partial")}</p>
      </div>
      <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="gateway-ops-soft-what">{softGuidance.whatHappened}</p>
      <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="gateway-ops-soft-safe">{softGuidance.safeToInfer}</p>
      <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="gateway-ops-soft-next">{softGuidance.nextAction}</p>
    </div>
  {/if}

  {#if showKpis && summary}
    <section
      class="card space-y-3 p-4"
      aria-labelledby="gateway-ops-metrics-status-heading"
      data-testid="gateway-ops-metrics-status"
    >
      <div class="flex flex-wrap items-center gap-2">
        <h2 id="gateway-ops-metrics-status-heading" class="text-sm font-semibold text-[var(--ellmgate-text)]">
          Safe metrics status
        </h2>
        <Badge variant="blue">Request-log aggregates</Badge>
        {#if aggregate.status === "partial"}
          <Badge variant="amber">Partial</Badge>
        {/if}
      </div>
      <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="gateway-ops-metrics-status-note">
        {metricsStatus.notes.aggregateOnly}
      </p>
      <p class="text-xs text-[var(--ellmgate-text-secondary)]" data-testid="gateway-ops-metrics-status-open">
        {metricsStatus.notes.durableRuntimeOpen}
      </p>
      <dl class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {#each metricsStatus.fields as field}
          <div
            class="flex justify-between gap-3 text-sm"
            data-presence={field.presence}
            data-testid={`gateway-ops-metrics-field-${field.key}`}
          >
            <dt class="text-[var(--ellmgate-text-secondary)]">
              {field.label}
              {#if field.estimated}
                <span class="ml-1 text-xs">(estimated)</span>
              {/if}
              {#if !field.available}
                <span class="ml-1 text-xs">({field.presence})</span>
              {/if}
            </dt>
            <dd class="tabular-nums text-[var(--ellmgate-text)]">{field.displayValue}</dd>
          </div>
        {/each}
      </dl>
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">{metricsStatus.notes.prometheusStub}</p>
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">{metricsStatus.notes.enterpriseOutOfScope}</p>
    </section>

    <section aria-labelledby="gateway-ops-kpi-heading" data-testid="gateway-ops-kpi-strip">
      <h2 id="gateway-ops-kpi-heading" class="mb-3 text-sm font-semibold text-[var(--ellmgate-text)]">
        Request volume and outcomes
      </h2>
      <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <div data-presence={gatewayOpsPresenceKind(summary.requests)}>
          <StatCard label="Total requests" value={formatGatewayOpsPresenceValue(summary.requests)} />
        </div>
        <div data-presence={gatewayOpsPresenceKind(summary.successfulRequests)}>
          <StatCard
            label="Successful"
            value={formatGatewayOpsPresenceValue(summary.successfulRequests)}
          />
        </div>
        <div data-presence={gatewayOpsPresenceKind(summary.failedRequests)}>
          <StatCard label="Failed" value={formatGatewayOpsPresenceValue(summary.failedRequests)} />
        </div>
        <div data-presence={gatewayOpsPresenceKind(summary.deniedRequests)}>
          <StatCard label="Denied" value={formatGatewayOpsPresenceValue(summary.deniedRequests)} />
        </div>
        <div data-presence={gatewayOpsPresenceKind(summary.unknownOutcomeRequests)}>
          <StatCard
            label="Unknown outcomes"
            value={formatGatewayOpsPresenceValue(summary.unknownOutcomeRequests)}
          />
        </div>
      </div>
    </section>

    <section aria-labelledby="gateway-ops-latency-heading" data-testid="gateway-ops-latency-strip">
      <h2 id="gateway-ops-latency-heading" class="mb-3 text-sm font-semibold text-[var(--ellmgate-text)]">
        Latency, tokens, and cost
      </h2>
      <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <div data-presence={gatewayOpsPresenceKind(summary.latencyMsAverage)}>
          <StatCard
            label="Latency avg"
            value={formatGatewayOpsPresenceValue(summary.latencyMsAverage, { kind: "latency" })}
          />
        </div>
        <div data-presence={gatewayOpsPresenceKind(summary.latencyMsP50)}>
          <StatCard
            label="Latency p50"
            value={formatGatewayOpsPresenceValue(summary.latencyMsP50, { kind: "latency" })}
          />
        </div>
        <div data-presence={gatewayOpsPresenceKind(summary.latencyMsP95)}>
          <StatCard
            label="Latency p95"
            value={formatGatewayOpsPresenceValue(summary.latencyMsP95, { kind: "latency" })}
          />
        </div>
        <div data-presence={gatewayOpsPresenceKind(summary.totalTokens)}>
          <StatCard
            label="Total tokens"
            value={formatGatewayOpsPresenceValue(summary.totalTokens, { kind: "tokens" })}
          />
        </div>
        <div data-presence={gatewayOpsPresenceKind(summary.estimatedCostMicroCents)}>
          <StatCard
            label="Estimated cost"
            value={formatGatewayOpsPresenceValue(summary.estimatedCostMicroCents, { kind: "cost" })}
          />
        </div>
      </div>
    </section>

    <section aria-labelledby="gateway-ops-primary-breakdowns-heading" data-testid="gateway-ops-primary-breakdowns">
      <h2 id="gateway-ops-primary-breakdowns-heading" class="mb-3 text-sm font-semibold text-[var(--ellmgate-text)]">
        Primary breakdowns
      </h2>
      <div class="grid gap-4 lg:grid-cols-2">
        {#each primaryBreakdowns as section}
          <section class="card p-4">
            <h3 class="mb-3 text-sm font-semibold text-[var(--ellmgate-text)]">{section.title}</h3>
            {#if section.rows.length === 0}
              <EmptyState message="No rows for this breakdown." />
            {:else}
              <div class="overflow-x-auto">
                <table class="w-full text-left text-sm">
                  <caption class="sr-only">{section.title}</caption>
                  <thead>
                    <tr class="border-b border-[var(--border)] text-[var(--ellmgate-text-secondary)]">
                      <th scope="col" class="py-2 pr-3 font-medium">{section.keyLabel}</th>
                      <th scope="col" class="py-2 font-medium">Count</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each section.rows as row}
                      {@const safeKey = sanitizeGatewayOpsBreakdownKey(row.key)}
                      <tr class="border-b border-[var(--border)] text-[var(--ellmgate-text)]">
                        <td class="max-w-[18rem] truncate py-2 pr-3 font-mono text-xs" title={safeKey}>
                          {safeKey}
                        </td>
                        <td class="py-2 tabular-nums">{row.count}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </section>
        {/each}
      </div>
    </section>

    <section aria-labelledby="gateway-ops-secondary-breakdowns-heading" data-testid="gateway-ops-secondary-breakdowns">
      <h2 id="gateway-ops-secondary-breakdowns-heading" class="mb-3 text-sm font-semibold text-[var(--ellmgate-text)]">
        Additional breakdowns
      </h2>
      <div class="grid gap-4 lg:grid-cols-2">
        {#each secondaryBreakdowns as section}
          <section class="card p-4">
            <h3 class="mb-3 text-sm font-semibold text-[var(--ellmgate-text)]">{section.title}</h3>
            {#if section.rows.length === 0}
              <EmptyState message="No rows for this breakdown." />
            {:else}
              <div class="overflow-x-auto">
                <table class="w-full text-left text-sm">
                  <caption class="sr-only">{section.title}</caption>
                  <thead>
                    <tr class="border-b border-[var(--border)] text-[var(--ellmgate-text-secondary)]">
                      <th scope="col" class="py-2 pr-3 font-medium">{section.keyLabel}</th>
                      <th scope="col" class="py-2 font-medium">Count</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each section.rows as row}
                      {@const safeKey = sanitizeGatewayOpsBreakdownKey(row.key)}
                      <tr class="border-b border-[var(--border)] text-[var(--ellmgate-text)]">
                        <td class="max-w-[18rem] truncate py-2 pr-3 font-mono text-xs" title={safeKey}>
                          {safeKey}
                        </td>
                        <td class="py-2 tabular-nums">{row.count}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </section>
        {/each}
      </div>
    </section>

    {#if showFailoverReadiness || showCacheReadiness}
      <section
        class="card p-4 text-sm"
        aria-labelledby="gateway-ops-readiness-heading"
        data-testid="gateway-ops-readiness-strip"
      >
        <h2 id="gateway-ops-readiness-heading" class="mb-3 font-semibold text-[var(--ellmgate-text)]">
          Readiness indicators
        </h2>
        <p class="mb-3 text-xs text-[var(--ellmgate-text-secondary)]">
          Shown only when the gateway reports these indicators. These are status indicators, not filters.
        </p>
        <dl class="grid gap-2 sm:grid-cols-2">
          {#if showFailoverReadiness}
            <div
              class="flex justify-between gap-3"
              data-presence={gatewayOpsPresenceKind(summary.failoverUsedCount)}
              data-testid="gateway-ops-readiness-failover"
            >
              <dt class="text-[var(--ellmgate-text-secondary)]">Failover used (aggregate)</dt>
              <dd class="tabular-nums">{formatGatewayOpsPresenceValue(summary.failoverUsedCount)}</dd>
            </div>
          {/if}
          {#if showCacheReadiness}
            <div
              class="flex justify-between gap-3"
              data-presence={gatewayOpsPresenceKind(summary.cacheHitCount)}
              data-testid="gateway-ops-readiness-cache"
            >
              <dt class="text-[var(--ellmgate-text-secondary)]">Cache hits (aggregate)</dt>
              <dd class="tabular-nums">{formatGatewayOpsPresenceValue(summary.cacheHitCount)}</dd>
            </div>
          {/if}
        </dl>
      </section>
    {/if}

    <section class="card p-4 text-sm" aria-labelledby="gateway-ops-presence-heading">
      <h2 id="gateway-ops-presence-heading" class="mb-3 font-semibold text-[var(--ellmgate-text)]">
        Redaction and completeness notes
      </h2>
      <dl class="grid gap-2 sm:grid-cols-2">
        <div class="flex justify-between gap-3" data-presence={gatewayOpsPresenceKind(summary.redactedCount)}>
          <dt class="text-[var(--ellmgate-text-secondary)]">Redacted</dt>
          <dd class="tabular-nums">{formatGatewayOpsPresenceValue(summary.redactedCount)}</dd>
        </div>
        <div class="flex justify-between gap-3" data-presence={gatewayOpsPresenceKind(summary.unknownCount)}>
          <dt class="text-[var(--ellmgate-text-secondary)]">Unknown</dt>
          <dd class="tabular-nums">{formatGatewayOpsPresenceValue(summary.unknownCount)}</dd>
        </div>
        <div
          class="flex justify-between gap-3"
          data-presence={gatewayOpsPresenceKind(summary.unavailableCount)}
        >
          <dt class="text-[var(--ellmgate-text-secondary)]">Unavailable</dt>
          <dd class="tabular-nums">{formatGatewayOpsPresenceValue(summary.unavailableCount)}</dd>
        </div>
        <div class="flex justify-between gap-3" data-presence={gatewayOpsPresenceKind(summary.omittedCount)}>
          <dt class="text-[var(--ellmgate-text-secondary)]">Omitted</dt>
          <dd class="tabular-nums">{formatGatewayOpsPresenceValue(summary.omittedCount)}</dd>
        </div>
      </dl>
    </section>

    <section
      class="card p-4 text-sm text-[var(--ellmgate-text-secondary)]"
      aria-labelledby="gateway-ops-retention-heading"
    >
      <h2 id="gateway-ops-retention-heading" class="mb-2 font-semibold text-[var(--ellmgate-text)]">
        Retention and completeness
      </h2>
      <p>
        Effective range: {summary.effectiveFrom} → {summary.effectiveTo}
        {#if summary.retentionWindowClamped}
          <Badge variant="amber">CE retention clamped</Badge>
        {/if}
      </p>
      <p class="mt-1">Completeness flags: {summary.completenessFlags.join(", ")}</p>
      <p class="mt-1">Usage deep link path: {aggregate.deepLinkUsagePath}</p>
      <p class="mt-2">{GATEWAY_OPS_CE_COPY.retention}</p>
      <p class="mt-1">{GATEWAY_OPS_CE_COPY.enterpriseOnly}</p>
      <p class="mt-1">{GATEWAY_OPS_CE_COPY.companion}</p>
    </section>
  {/if}
</div>
