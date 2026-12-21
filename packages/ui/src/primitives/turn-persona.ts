export function turnPersonaLabel(name?: string | null): string {
  const label = name?.trim()
  if (label === "build") return "Build Agent"
  if (label === "plan") return "Plan Agent"
  return label || "Assistant"
}
