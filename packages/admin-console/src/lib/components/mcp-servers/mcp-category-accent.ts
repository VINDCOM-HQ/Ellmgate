const MCP_CATEGORY_ACCENT_TOKENS: Record<string, string> = {
  "source-control": "var(--ellmgate-mcp-category-source-control)",
  "work-tracking": "var(--ellmgate-mcp-category-work-tracking)",
  "knowledge-comms": "var(--ellmgate-mcp-category-knowledge-comms)",
  automation: "var(--ellmgate-mcp-category-automation)",
  "observability-platform": "var(--ellmgate-mcp-category-observability-platform)",
  "data-databases": "var(--ellmgate-mcp-category-data-databases)",
  design: "var(--ellmgate-mcp-category-design)",
  "developer-tools": "var(--ellmgate-mcp-category-developer-tools)",
  business: "var(--ellmgate-mcp-category-business)",
}

export function categoryAccent(id: string): string {
  return MCP_CATEGORY_ACCENT_TOKENS[id] ?? "var(--ellmgate-text-secondary)"
}
