<script lang="ts">
  import EnterpriseViewHost from "#lib/components/EnterpriseViewHost.svelte"
  import type { PageProps } from "./$types"

  let { data }: PageProps = $props()
</script>

<EnterpriseViewHost view={data.enterpriseView} featureLabel="Session Activity" props={{ data }} />
