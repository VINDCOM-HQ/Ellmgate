<script lang="ts">
  import { PersonaActivityView } from "#lib/personas/persona-activity-view.ts"
</script>

<p class="mt-2 text-xs text-[var(--ellmgate-text-secondary)]" data-testid="usage-persona-note">
  Desktop, TUI, VS Code and the console record the persona that answered. {PersonaActivityView.REPORTED_BY_CLIENT} Usage recorded before clients reported the persona, and usage from clients that send none, counts under Not attributed.
</p>
