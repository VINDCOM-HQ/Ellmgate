import { SkillSummary } from "@vindcom/platform-core/gateway-api/schemas.gen"
import type { ManagedSkillListItem } from "@/utils/composer-prompt-extras"
import { fetchGatewayList } from "./gateway-list"

export function managedSkillItems(rows: readonly SkillSummary[]): ManagedSkillListItem[] {
  return rows
    .filter((row) => !row.disabled && row.name.trim().length > 0)
    .map((row) => {
      const description = row.description?.trim() ?? ""
      const name = row.name.trim()
      return description.length > 0 ? { name, description } : { name }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export async function fetchManagedSkills(gatewayUrl: string, fetchImpl: typeof fetch): Promise<ManagedSkillListItem[]> {
  return managedSkillItems(await fetchGatewayList(gatewayUrl, fetchImpl, "/api/v1/skills", SkillSummary, "skills"))
}
