import { nowMs } from "@vindcom/admin-console-core/clock"
import { GatewayPolicyApi } from "@vindcom/platform-core/internal-api/gateway-policy"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { resolveConfiguredIntegrationTenantId } from "#lib/server/integration-access-key.ts"
import {
  decodeFeedCursorV2,
  encodeFeedCursorV2,
  listRevocationsV2,
  parseFeedSince,
} from "#lib/server/enrollment/revocation-feed-v2.ts"
import { recordGatewayFeedPoll } from "#lib/server/enrollment/gateway-feed-poll.ts"
import { pollerIdentity, recordGatewayPoller } from "#lib/server/enrollment/gateway-pollers.ts"
import { GATEWAY_REVOCATION_AUDIENCE, signRevocation } from "#lib/server/enrollment/signing.ts"
import type { RequestHandler } from "./$types"

type Query = GatewayPolicyApi.RevocationFeedQuery

type FeedKinds = { readonly includeBot: boolean }

function feedKinds(request: Request): FeedKinds {
  const { capabilities } = pollerIdentity(request)
  return {
    includeBot: capabilities.includes(UserKeyDocuments.BOT_FEED_CAPABILITY),
  }
}

async function feed(tenantId: string, query: Query, kinds: FeedKinds): Promise<string> {
  const after = query.cursor ? decodeFeedCursorV2(query.cursor) : null
  if (query.cursor && !after) throw new ApiError(400, "The cursor is not valid", "invalid_cursor")
  const since = query.since === undefined ? undefined : parseFeedSince(query.since, nowMs())
  if (since === null) throw validationError("since", "Must be a recent RFC 3339 UTC time")
  const page = await listRevocationsV2({ tenantId, after, limit: query.limit, ...kinds, ...(since ? { since } : {}) })
  const position: UserKeyDocuments.FeedPosition = query.cursor
    ? { kind: "cursor", value: query.cursor }
    : query.since !== undefined
      ? { kind: "since", value: query.since }
      : { kind: "start" }
  const feed: UserKeyDocuments.RevocationFeedV2 = {
    v: UserKeyProtocol.VERSION_2,
    revocations: page.entries,
    nextCursor: page.last ? encodeFeedCursorV2(page.last) : (query.cursor ?? null),
    pollIntervalSeconds: EnrollmentProtocol.REVOCATION_POLL_INTERVAL_SECONDS,
    position,
  }
  return JSON.stringify(UserKeyDocuments.RevocationFeedV2.parse(feed))
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    requireGatewayService(request)
    const query = parseInput(GatewayPolicyApi.RevocationFeedQuery, Object.fromEntries(url.searchParams))
    const tenantId = await resolveConfiguredIntegrationTenantId()
    const rawBody = await feed(tenantId, query, feedKinds(request))
    await recordGatewayFeedPoll(nowMs())
    await recordGatewayPoller(request)
    const signature = await signRevocation({
      tenantId,
      principal: GATEWAY_REVOCATION_AUDIENCE,
      audience: GATEWAY_REVOCATION_AUDIENCE,
      rawBody,
      version: UserKeyProtocol.REVOCATION_VERSION_LABEL_V2,
    })
    return new Response(rawBody, {
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        [ConfigSignature.SIGNATURE_HEADER]: signature,
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
