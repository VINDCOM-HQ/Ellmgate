export function startupDependencyBypassEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = env.ADMIN_CONSOLE_STARTUP_SKIP_DEPS?.trim().toLowerCase()
  return value === "1" || value === "true"
}
