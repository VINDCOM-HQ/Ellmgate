import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { presentedBearer } from "#lib/server/bearer.ts"

export async function bearerHashOf(request: Request): Promise<string | null> {
  const bearer = presentedBearer(request)
  if (!bearer) return null
  try {
    return await UserKeyProtocol.ath(bearer)
  } catch {
    return null
  }
}
