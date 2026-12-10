import { ApiError } from "@vindcom/platform-core/http/api-error"
import { requireRole } from "../../auth"
import { requireLicenseFeature } from "../../license-features"
import {
  DocumentationSourceInput,
  lockedDocumentationSource,
  recreateDocumentationSource,
} from "../../assistant-doc-sources"
import { ConsoleRestore } from "../target"

const DOC_SOURCE_FIELDS = ["name", "url"] as const

const REFUSED_STATUSES = new Set([400, 404, 409])

async function authorizeDocSources(request: Request): ReturnType<ConsoleRestore.Target["authorize"]> {
  const auth = await requireRole(request, "manage_platform")
  await requireLicenseFeature(auth.tenantId, "consoleAssistant")
  return auth
}

async function recreated(
  tenantId: string,
  id: string,
  recorded: DocumentationSourceInput,
): Promise<DocumentationSourceInput> {
  try {
    const created = await recreateDocumentationSource(tenantId, id, recorded)
    return { name: created.name, url: created.url }
  } catch (error) {
    if (error instanceof ApiError && REFUSED_STATUSES.has(error.status)) throw ConsoleRestore.invalid(error.message)
    throw error
  }
}

function sameSource(current: DocumentationSourceInput, recorded: DocumentationSourceInput): boolean {
  return current.name === recorded.name && current.url === recorded.url
}

const assistantDocSource: ConsoleRestore.Target = {
  resource: "assistant_doc_source",
  authorize: authorizeDocSources,
  fields: DOC_SOURCE_FIELDS,
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) => lockedDocumentationSource(tenantId, ConsoleRestore.key(resourceKey)),
  apply: async ({ actor, resourceKey, values, current }) => {
    const id = ConsoleRestore.key(resourceKey)
    const recorded = ConsoleRestore.parse(
      DocumentationSourceInput,
      ConsoleRestore.pickDefined(values, DOC_SOURCE_FIELDS),
    )
    if (current === null) return { before: null, after: await recreated(actor.tenantId, id, recorded) }
    const existing = await lockedDocumentationSource(actor.tenantId, id)
    if (!existing) throw ConsoleRestore.staleWrite()
    if (!sameSource(existing, recorded)) {
      throw ConsoleRestore.invalid("A documentation page cannot be edited; remove it and add it again.")
    }
    return { before: existing, after: existing }
  },
  publish: async () => undefined,
}

export const assistantRestoreTargets: readonly ConsoleRestore.Target[] = [assistantDocSource]
