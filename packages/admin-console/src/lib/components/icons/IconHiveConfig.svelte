<script lang="ts">
  let { class: className = "", strokeWidth = 1.8 }: { class?: string; strokeWidth?: number } = $props()
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  class={className}
  width="24"
  height="24"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={strokeWidth}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d="M8 6H16L18 11.5L16.8 18H7.2L6 11.5L8 6Z" />
  <path d="M7 11.5H17" />
  <circle cx="12" cy="14.6" r="2" />
  <path d="M12 11.3V10.1" />
  <path d="M12 19.1V17.9" />
  <path d="M9.3 14.6H8.1" />
  <path d="M15.9 14.6H14.7" />
</svg>
