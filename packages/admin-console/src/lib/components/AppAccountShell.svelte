<script lang="ts">
  import type { Snippet } from "svelte"
  import TronGrid from "#lib/components/TronGrid.svelte"
  import { imageFallback } from "#lib/image-fallback.ts"
  import "#lib/styles/auth.css"

  let {
    title,
    introHeading,
    intro,
    cardHeading,
    cardSubtitle = null,
    children,
  }: {
    title: string
    introHeading: string
    intro: string
    cardHeading: string
    cardSubtitle?: string | null
    children: Snippet
  } = $props()

  let logoError = $state(false)
</script>

<svelte:head>
  <title>{title} - Ellmgate</title>
</svelte:head>

<div class="login-page">
  <TronGrid />

  <div class="login-page-orb login-page-orb-1" aria-hidden="true"></div>
  <div class="login-page-orb login-page-orb-2" aria-hidden="true"></div>

  <div class="login-page-watermark" aria-hidden="true">
    {#if logoError}
      <div class="login-watermark-fallback">E</div>
    {:else}
      <img
        src="/assets/branding/logo-light.svg"
        alt=""
        class="login-watermark-logo"
        draggable={false}
        {@attach imageFallback(() => { logoError = true })}
      />
    {/if}
  </div>

  <main class="login-shell">
    <section class="login-intro" aria-labelledby="app-sign-in-intro-heading">
      <div class="login-product-id">
        <div class="login-product-copy">
          <img src="/assets/branding/full-logo-light.svg" alt="Ellmgate" class="login-product-fulllogo" draggable={false} />
        </div>
      </div>

      <div class="login-intro-copy">
        <h1 id="app-sign-in-intro-heading">{introHeading}</h1>
        <p>{intro}</p>
      </div>

      <p class="login-intro-footer">&copy; {new Date().getFullYear()} Ellmgate</p>
    </section>

    <section class="login-form-column" aria-labelledby="app-sign-in-card-heading">
      <div class="login-card">
        <div class="login-header">
          <h2 id="app-sign-in-card-heading">{cardHeading}</h2>
          {#if cardSubtitle}
            <p>{cardSubtitle}</p>
          {/if}
        </div>
        {@render children()}
      </div>
    </section>
  </main>
</div>

<style>
  .login-card :global(.app-sign-in-link) {
    margin-top: 1rem;
    background: none;
    border: none;
    color: color-mix(in srgb, var(--ellmgate-primary) 80%, var(--ellmgate-text));
    font-size: 0.8125rem;
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 2px;
    opacity: 0.75;
  }

  .login-card :global(.app-sign-in-link:hover:not(:disabled)) {
    opacity: 1;
  }
</style>
