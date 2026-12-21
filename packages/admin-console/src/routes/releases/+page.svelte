<script lang="ts">
  import PageHeader from "#lib/components/PageHeader.svelte"
  import type { PageProps } from "./$types"

  let { data }: PageProps = $props()

  const serverLabels = {
    "admin-console": "Admin Console",
    gateway: "Gateway",
    "web-ui": "Web UI",
  } as const
  const serverComponents = Object.keys(serverLabels) as Array<keyof typeof serverLabels>
  const clients = [["desktop", "Desktop"], ["tui", "TUI"], ["vscode", "VS Code"]] as const
</script>

<div class="mx-auto max-w-6xl space-y-8 p-6">
  <PageHeader title="Releases" description="Review available versions and download packages for managed deployment." />

  {#if data.versions}
    <section aria-labelledby="release-versions" class="space-y-3">
      <h2 id="release-versions" class="text-lg font-semibold">Versions</h2>
      <div class="overflow-x-auto rounded-lg border border-[var(--ellmgate-border)]">
        <table class="w-full text-left text-sm">
          <thead class="border-b border-[var(--ellmgate-border)] text-[var(--ellmgate-text-secondary)]">
            <tr>
              <th scope="col" class="px-4 py-2 font-medium">Component</th>
              <th scope="col" class="px-4 py-2 font-medium">Installed</th>
              <th scope="col" class="px-4 py-2 font-medium">Upstream</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-[var(--ellmgate-border)]">
            {#each serverComponents as component (component)}
              <tr>
                <th scope="row" class="px-4 py-2 font-medium">{serverLabels[component]}</th>
                <td class="px-4 py-2">{data.installedVersions[component] ?? "Unknown"}</td>
                <td class="px-4 py-2">{data.versions[component] ?? "Unavailable"}</td>
              </tr>
            {/each}
            {#each clients as [component, label] (component)}
              <tr>
                <th scope="row" class="px-4 py-2 font-medium">{label}</th>
                <td class="px-4 py-2 text-[var(--ellmgate-text-secondary)]">Varies by device</td>
                <td class="px-4 py-2">{data.versions[component] ?? "Unavailable"}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  {/if}

  {#if !data.catalogAvailable}
    <p role="status" class="rounded-lg border border-[var(--ellmgate-border)] p-4 text-sm text-[var(--ellmgate-text-secondary)]">
      Verified package and image details are unavailable in the console.
    </p>
  {:else}
    <section aria-labelledby="server-releases" class="space-y-3">
      <h2 id="server-releases" class="text-lg font-semibold">Server images</h2>
      {#if data.serverImages.length}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">Use the image digest when updating your server deployment.</p>
        <ul class="divide-y divide-[var(--ellmgate-border)] rounded-lg border border-[var(--ellmgate-border)]">
          {#each data.serverImages as image (image.artifactId)}
            <li class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3">
              <span class="font-medium">{serverLabels[image.component as keyof typeof serverLabels]} <span class="ml-2 font-normal">v{image.version}</span></span>
              <code class="break-all text-xs text-[var(--ellmgate-text-secondary)]">{image.digest}</code>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">This catalogue has no server images.</p>
      {/if}
    </section>

  {/if}

  {#if data.catalogAvailable || data.portal}
    <section aria-labelledby="managed-packages" class="space-y-3">
      <h2 id="managed-packages" class="text-lg font-semibold">Client packages</h2>
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">Deploy packages through Intune, SCCM, or your existing device management tools.</p>
      {#if data.portal}
        <a href={data.portal} referrerpolicy="no-referrer" class="font-medium underline underline-offset-4">Open Enterprise downloads</a>
      {:else if data.packages.length}
        <ul class="divide-y divide-[var(--ellmgate-border)] rounded-lg border border-[var(--ellmgate-border)]">
          {#each data.packages as pkg (pkg.artifactId)}
            <li class="space-y-1 px-4 py-3">
              <div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                <a href={pkg.href} referrerpolicy="no-referrer" class="break-all font-medium underline underline-offset-4">{pkg.fileName}</a>
                <span class="text-sm text-[var(--ellmgate-text-secondary)]">{pkg.platform} | v{pkg.version}</span>
              </div>
              <code class="break-all text-xs text-[var(--ellmgate-text-secondary)]">{pkg.digest}</code>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">No managed packages are available from this catalogue.</p>
      {/if}
    </section>
  {/if}
</div>
