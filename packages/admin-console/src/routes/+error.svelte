<script lang="ts">
  import { page } from "$app/state"
  import type { Component } from "svelte"
  import { CircleAlert, Compass, Hourglass, LogIn, ServerCrash, ShieldAlert } from "@lucide/svelte"
  import { stripCallbackQuery } from "#lib/callback-query.ts"
  import EnterpriseRequired from "#lib/components/EnterpriseRequired.svelte"
  import { enterpriseErrorView } from "#lib/enterprise-ui/error-view.ts"
  import { errorPageView, type ErrorPageAction, type ErrorPageIcon } from "#lib/error-page-view.ts"

  const ICONS: Readonly<Record<ErrorPageIcon, Component>> = {
    not_found: Compass,
    sign_in: LogIn,
    forbidden: ShieldAlert,
    wait: Hourglass,
    server: ServerCrash,
    request: CircleAlert,
  }

  const TONES: Readonly<Record<ErrorPageIcon, "primary" | "warning" | "error">> = {
    not_found: "primary",
    sign_in: "primary",
    forbidden: "warning",
    wait: "warning",
    server: "error",
    request: "warning",
  }

  const signedIn = $derived(page.data?.authenticated === true)
  const view = $derived(errorPageView(page.status, signedIn))
  const requestId = $derived(view.showReference ? page.error?.requestId : undefined)
  const enterpriseView = $derived(enterpriseErrorView(page.status, page.error ?? null))
  const Icon = $derived(ICONS[view.icon])

  $effect(() => {
    if (page.url.search !== "") stripCallbackQuery(window.location, window.history)
  })
</script>

<svelte:head>
  <title>{view.title} · Ellmgate</title>
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

{#snippet action(item: ErrorPageAction, look: "btn-primary" | "btn-ghost")}
  {#if item.kind === "link"}
    <a href={item.href} class={look}>{item.label}</a>
  {:else}
    <button type="button" class={look} onclick={() => window.location.reload()}>{item.label}</button>
  {/if}
{/snippet}

{#if enterpriseView?.kind === "edition"}
  <EnterpriseRequired variant="edition" featureLabel={enterpriseView.featureLabel} />
{:else if enterpriseView?.kind === "licence"}
  <EnterpriseRequired variant="licence" featureLabel={enterpriseView.featureLabel} access={enterpriseView.access} />
{:else}
  <section
    class="flex min-h-[60vh] items-center justify-center px-4 py-12"
    data-testid="error-page"
    data-status={view.status}
    aria-labelledby="error-page-title"
  >
    <div class="card w-full max-w-md p-8 text-center">
      <div class="empty-state-icon error-page-icon" data-tone={TONES[view.icon]}>
        <Icon class="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
      </div>
      <p class="error-page-status">Error {view.status}</p>
      <h1 id="error-page-title" class="mt-2 text-2xl font-semibold text-[var(--ellmgate-text)]">{view.title}</h1>
      <p class="mt-2 text-sm text-[var(--ellmgate-text-secondary)]">{view.message}</p>
      {#if requestId}
        <p class="mt-4 text-xs text-[var(--ellmgate-text-secondary)]">
          Support reference:
          <code class="select-all font-mono" data-testid="error-request-id">{requestId}</code>
        </p>
      {/if}
      <div class="mt-6 flex flex-wrap items-center justify-center gap-3">
        {@render action(view.primary, "btn-primary")}
        {#if view.secondary}
          {@render action(view.secondary, "btn-ghost")}
        {/if}
      </div>
    </div>
  </section>
{/if}
