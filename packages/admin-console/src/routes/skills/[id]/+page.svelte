<script lang="ts">
  import SkillConfiguration from "../SkillConfiguration.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <SkillConfiguration resourceId={page.params.id} />
{/key}
