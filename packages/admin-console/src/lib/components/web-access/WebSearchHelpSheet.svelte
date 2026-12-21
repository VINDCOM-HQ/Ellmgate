<script lang="ts">
  import { ExternalLink } from "@lucide/svelte"
  import { CATEGORIES } from "@ellmgate-ai/web-categories"
  import Sheet from "#lib/components/Sheet.svelte"
  import { SEARCH_SERVICE_SETUP_DOCS_URL } from "./search-service-status"

  let { open = $bindable(false), threatFeeds }: { open?: boolean; threatFeeds: boolean } = $props()

  const CODE = "rounded bg-[var(--muted)] px-1 py-0.5 font-mono text-xs"
  const PANEL = "rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4"
  const HEADING = "mb-2 font-semibold text-[var(--ellmgate-text)]"
  const LIST = "list-inside list-disc space-y-1.5 text-[var(--ellmgate-text-secondary)]"

  const TROUBLESHOOTING = [
    {
      symptom: "Agents say web search is unavailable",
      fix: "Check the status at the top of the page. The search service must be deployed and reachable from the gateway.",
    },
    { symptom: "No search results", fix: "In allowlist mode an empty allowed list blocks everything. Add trusted domains." },
    {
      symptom: "Site blocked unexpectedly",
      fix: "Use Test a domain to see which rule matches, then allow it as an exception or copy the wrong-category report.",
    },
    {
      symptom: "Policy not enforced",
      fix: "Check that the policy is applied, Enforcement is set to Enforce, and you selected Save Policy. Changes apply within about 30 seconds.",
    },
  ] as const
</script>

<Sheet bind:open title="Web search policy" width="2xl">
  {#snippet content()}
    <div class="space-y-6 px-6 py-5 text-sm text-[var(--ellmgate-text)]">
      <p class="text-[var(--ellmgate-text-secondary)]">
        This policy decides which sites agents can reach when they search the web, fetch a page, run a shell command
        or pass an address to a tool. Blocked pages fail with an error and blocked search results are removed before
        the agent sees them.
      </p>

      <div>
        <h3 class={HEADING}>Set it up in four steps</h3>
        <ol class="list-inside list-decimal space-y-1.5 text-[var(--ellmgate-text-secondary)]">
          <li>Check the status at the top of the page says web search is working.</li>
          <li>Under <span class="font-medium text-[var(--ellmgate-text)]">Rules</span>, pick Blocklist or Allowlist. Start in Observe only if you are unsure.</li>
          <li>Under <span class="font-medium text-[var(--ellmgate-text)]">Domains</span>, tick categories and add the sites to block or allow.</li>
          <li>Select <span class="font-medium text-[var(--ellmgate-text)]">Save Policy</span>. Nothing changes until you save.</li>
        </ol>
      </div>

      <div>
        <h3 class={HEADING}>The search service</h3>
        <div class="{PANEL} space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>
            Every search and page fetch runs on your Ellmgate gateway, never on users' machines, and provider-native
            search is never used. Searches go to your organisation's Ellmgate search index, a SearXNG service that
            whoever operates this deployment runs alongside the gateway and admin console. It cannot be chosen here.
          </p>
          <p>
            Without it, web search does not work: agents are told search is unavailable. Page fetches and the domain
            rules still work.
          </p>
          <a
            href={SEARCH_SERVICE_SETUP_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 font-medium text-[var(--ellmgate-text)] underline"
          >
            How to deploy the search service
            <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>

      <div>
        <h3 class={HEADING}>Rules</h3>
        <ul class={LIST}>
          <li><span class="font-medium text-[var(--ellmgate-text)]">Blocklist</span> allows every site except the ones you block.</li>
          <li><span class="font-medium text-[var(--ellmgate-text)]">Allowlist</span> blocks every site except the ones you allow.</li>
          <li><span class="font-medium text-[var(--ellmgate-text)]">Enforce</span> refuses blocked sites and withholds blocked results; each block is logged.</li>
          <li>
            <span class="font-medium text-[var(--ellmgate-text)]">Observe only</span> blocks nothing by your domain
            rules and logs each request they would block as Would block. Private addresses, credential checks and rate
            limits still apply.
          </li>
        </ul>
      </div>

      <div>
        <h3 class={HEADING}>How domains match</h3>
        <ul class={LIST}>
          <li>Enter domains without the protocol: <code class={CODE}>example.com</code>, not <code class={CODE}>https://…</code></li>
          <li><code class={CODE}>example.com</code> also covers <code class={CODE}>docs.example.com</code>; <code class={CODE}>*.example.com</code> covers subdomains only.</li>
          <li><code class={CODE}>www.example.com</code> also matches <code class={CODE}>example.com</code>, but no other subdomain.</li>
          <li>Allowed domains always win over blocked categories and custom blocked domains.</li>
        </ul>
      </div>

      <div>
        <h3 class={HEADING}>Blocked categories</h3>
        <p class="mb-2 text-[var(--ellmgate-text-secondary)]">
          Blocklist mode only. The Ellmgate category list ships with each release. Categories marked Limited coverage
          list only well-known sites, so add anything else to Custom blocked domains. Business services on the safety
          net, such as identity providers, cloud consoles and code hosts, are never blocked by a category.
        </p>
        <ul class={LIST}>
          {#each CATEGORIES as category (category.id)}
            <li><span class="font-medium text-[var(--ellmgate-text)]">{category.label}</span>{category.limited ? " (limited coverage)" : ""}: {category.help}</li>
          {/each}
        </ul>
      </div>

      <div>
        <h3 class={HEADING}>Privacy and local access</h3>
        <ul class={LIST}>
          <li>
            The activity log keeps hostnames only, for 90 days. Search terms are added only when recording is on;
            search text that contains a credential or secret is refused, never recorded.
          </li>
          <li>
            Allowing local services lets AI shell commands reach the user's own development servers, databases and
            Docker while internet traffic still goes through this policy. A service that forwards traffic can bypass
            it, so turn it off for the strictest enforcement.
          </li>
        </ul>
      </div>

      {#if threatFeeds}
        <div>
          <h3 class={HEADING}>Threat feeds</h3>
          <p class="text-[var(--ellmgate-text-secondary)]">
            Live threat lists your organisation subscribes to block new malicious domains between releases. A feed
            blocks nothing until it is fetched and activated.
          </p>
        </div>
      {/if}

      <div>
        <h3 class={HEADING}>Troubleshooting</h3>
        <dl class="divide-y divide-[var(--ellmgate-border)] rounded-lg border border-[var(--ellmgate-border)]">
          {#each TROUBLESHOOTING as row (row.symptom)}
            <div class="grid gap-1 px-4 py-2.5 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4">
              <dt class="font-medium text-[var(--ellmgate-text)]">{row.symptom}</dt>
              <dd class="text-[var(--ellmgate-text-secondary)]">{row.fix}</dd>
            </div>
          {/each}
        </dl>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex justify-end px-6 py-4"><button class="btn-primary" onclick={() => { open = false }}>Got it</button></div>
  {/snippet}
</Sheet>
