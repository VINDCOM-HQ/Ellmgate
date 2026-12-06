import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { EllmgateLicenceDocument, EllmgateLicenceDocumentId } from "#lib/ellmgate-licence-types.ts"

const DOCUMENT_META: Record<EllmgateLicenceDocumentId, Omit<EllmgateLicenceDocument, "markdown">> = {
  sustainable_use: {
    id: "sustainable_use",
    title: "Ellmgate Fair-Code License",
    shortTitle: "Community (fair-code)",
    filename: "licence.md",
    publicPath: "/legal/licence.md",
    summary:
      "Fair-code licence for the core Ellmgate platform: free for internal business, personal, and non-commercial use. Prohibits reselling or hosting Ellmgate as a commercial product without agreement.",
  },
  enterprise: {
    id: "enterprise",
    title: "Ellmgate Enterprise License",
    shortTitle: "Enterprise",
    filename: "licence_enterprise.md",
    publicPath: "/legal/licence_enterprise.md",
    summary:
      "Governs Enterprise-only source (.ee. components) and commercial uses such as OEM, white-label, or multi-tenant hosted offerings. Requires valid Enterprise activation and/or a written commercial agreement.",
  },
}

function adminConsoleRoot(): string {
  return join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..")
}

async function readLicenceMarkdown(filename: string): Promise<string> {
  const packageRoot = adminConsoleRoot()
  const candidates = [join(packageRoot, "static", "legal", filename), join(packageRoot, "..", "..", filename)]

  for (const candidate of candidates) {
    try {
      return await readFile(candidate, "utf8")
    } catch {
      continue
    }
  }

  return ""
}

export async function loadEllmgateLicenceDocuments(): Promise<EllmgateLicenceDocument[]> {
  const ids: EllmgateLicenceDocumentId[] = ["sustainable_use", "enterprise"]
  const documents = await Promise.all(
    ids.map(async (id) => {
      const meta = DOCUMENT_META[id]
      const markdown = await readLicenceMarkdown(meta.filename)
      return { ...meta, markdown }
    }),
  )
  return documents
}

export const ELLMGATE_SOFTWARE_LICENCE_MODEL = {
  modelName: "Fair-code",
  modelDescription:
    "Ellmgate is source-available under fair-code terms: use and modify freely for internal business purposes; commercial resale or hosted platform offerings require an Enterprise commercial agreement.",
  licensor: "VINDCOM",
  copyrightYears: "2025–2026",
  allowedUses: [
    "Self-host Ellmgate for your organisation’s internal AI agent operations",
    "Modify core source for internal business purposes",
    "Build MCP, plugin, and skill integrations",
    "Provide paid consulting or implementation services about Ellmgate (not reselling the platform itself)",
    "Activate Community or Enterprise product editions via the official activation server",
  ],
  restrictedUses: [
    "White-labelling or selling Ellmgate (or a substantially similar fork) as your own platform product",
    "Charging third parties for hosted access to Ellmgate as the primary offering",
    "Using Enterprise (.ee.) source without a valid Enterprise licence",
    "Removing copyright or licence notices from distributions",
  ],
  editionNotes: {
    community:
      "Community product activation unlocks Community features (including the console assistant). Core source remains under the Ellmgate Fair-Code License.",
    enterprise:
      "Enterprise product activation unlocks Enterprise features in software. Commercial OEM, embed, or MSP platform use may additionally require a written agreement.",
  },
} as const
