<script lang="ts">
  import { BrowserSessionClient } from "#lib/browser-session-client.ts"
  import { LoginReturn } from "#lib/login-return.ts"
  import { ConsoleAccessRefusal } from "#lib/console-access-refusal.ts"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { goto } from "$app/navigation"

  let status = $state("Verifying authentication...")

  onMount(async () => {
    const code = page.url.searchParams.get("code")
    const error = page.url.searchParams.get("error")
    const returnedState = page.url.searchParams.get("state")

    if (error) {
      goto(`/login?error=${encodeURIComponent(error)}`)
      return
    }

    const expectedState = sessionStorage.getItem("oauth_state")
    sessionStorage.removeItem("oauth_state")
    if (!returnedState || returnedState !== expectedState) {
      goto("/login?error=invalid_state")
      return
    }

    if (!code) {
      goto("/login?error=missing_code")
      return
    }

    const codeVerifier = sessionStorage.getItem("oauth_code_verifier")
    sessionStorage.removeItem("oauth_code_verifier")
    const nonce = sessionStorage.getItem("oauth_nonce")
    sessionStorage.removeItem("oauth_nonce")
    if (!nonce) {
      goto("/login?error=invalid_state")
      return
    }

    const returnUrl = sessionStorage.getItem("oauth_return_url")
    sessionStorage.removeItem("oauth_return_url")
    const safeReturnUrl = LoginReturn.safePath(returnUrl, window.location.origin) ?? "/"

    status = "Exchanging authorization code..."
    await exchangeToken(code, codeVerifier, nonce, safeReturnUrl)
  })

  async function exchangeToken(code: string, codeVerifier: string | null, nonce: string, returnUrl: string) {
    try {
      await BrowserSessionClient.signInWithCode({ code, codeVerifier: codeVerifier ?? undefined, nonce })
      status = "Redirecting..."
      window.location.replace(returnUrl)
    } catch (error) {
      if (ConsoleAccessRefusal.matches(error)) {
        window.location.replace(ConsoleAccessRefusal.PAGE)
        return
      }
      goto("/login?error=token_exchange_failed")
    }
  }
</script>

<svelte:head>
  <title>Authenticating - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
  <div class="text-center">
    <div class="h-8 w-8 animate-spin rounded-full border-2 border-[var(--ellmgate-border)] mx-auto mb-4" style="border-top-color:var(--ellmgate-primary, #3b82f6)"></div>
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">{status}</p>
  </div>
</div>
