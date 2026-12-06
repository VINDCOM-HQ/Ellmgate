<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"

  let { open = $bindable(false) }: { open?: boolean } = $props()
</script>

<Sheet bind:open title="Usage & Limits" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>Monitor token consumption and cost across your organization. Set limits by scope to control spend and enforce governance policies.</p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Usage Analytics</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li>Set <strong class="text-[var(--ellmgate-text-secondary)]">From / To</strong> dates and <strong class="text-[var(--ellmgate-text-secondary)]">Group By</strong> (day includes model usage per day; also model, user, agent, department), then click Apply.</li>
          <li>Summary cards show total tokens, cost, requests, and active models for the selected period.</li>
          <li>Governance widgets highlight unassigned spend, top departments, and limits near or over threshold.</li>
          <li>Export chargeback CSV for finance and cost allocation reporting.</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Health metrics</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Avg Latency</strong> — mean end-to-end duration per usage event with recorded latency.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Gateway Error Rate</strong> — percentage of failed gateway chats (errors and cancellations) in the period.</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Token Usage chart</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Chart type</strong> — Bar, Line, or Pie (independent of the date-range filter above).</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Period</strong> — Day (every day this month), Month (every month this year), or Year (2 years before and after).</li>
          <li>Subtitle includes total tokens, cost, and request count for the chart period.</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Breakdown table</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-2">Rows follow the Group By dimension. Day view lists each model used per day. All groupings include these token columns:</p>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[120px]">Column</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr><td class="px-4 py-2.5 font-medium align-top">Input / Output</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Standard prompt and completion tokens.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Reasoning</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Extended thinking / reasoning tokens where reported by the provider.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Cache Read / Cache Write</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Prompt cache hit and creation tokens.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Cost / Requests</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Spend in micro-cents and completed request count. A totals row sums the visible period.</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Token Limits tab</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">Configure caps on the Token Limits tab. The table shows name, limit type, target scope, period, caps, status, and edit/delete actions.</p>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]"><tr><th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500 w-[120px]">Field</th><th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">Description</th></tr></thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr><td class="px-4 py-2.5 font-medium align-top">Name</td><td class="px-4 py-2.5 text-slate-500">Descriptive label for the limit.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Target</td><td class="px-4 py-2.5 text-slate-500">Global, role (select role), or department (select department).</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Period</td><td class="px-4 py-2.5 text-slate-500">Daily or monthly reset window.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Limit Type</td><td class="px-4 py-2.5 text-slate-500">Token cap, cost cap (micro-cents), or both.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Start / End</td><td class="px-4 py-2.5 text-slate-500">Optional validity window for temporary limits.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Enabled</td><td class="px-4 py-2.5 text-slate-500">Disabled limits are retained but not enforced.</td></tr>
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
