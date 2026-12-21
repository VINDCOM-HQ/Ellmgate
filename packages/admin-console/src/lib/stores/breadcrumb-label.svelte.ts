let label = $state<{ path: string; text: string } | null>(null)

export function setBreadcrumbLabel(path: string, text: string): void {
  label = { path, text }
}

export function clearBreadcrumbLabel(path: string): void {
  if (label?.path === path) label = null
}

export function breadcrumbLabelFor(path: string): string | null {
  return label?.path === path ? label.text : null
}
