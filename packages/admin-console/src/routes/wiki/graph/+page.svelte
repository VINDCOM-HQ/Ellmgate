<script lang="ts">
  import EnterpriseViewHost from "#lib/components/EnterpriseViewHost.svelte"
  import type { PageProps } from "./$types"

  let { data, form }: PageProps = $props()
</script>

<EnterpriseViewHost view={data.enterpriseView} featureLabel="HiveMind Wiki" props={{ data, form }} />
