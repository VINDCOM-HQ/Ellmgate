import { ifNoneMatchHolds } from "#lib/server/conditional-request.ts"

export function notModified(etag: string): Response {
  return new Response(null, { status: 304, headers: { ETag: etag } })
}

export function configHeadResponse(request: Request, etag: string): Response {
  if (ifNoneMatchHolds(request, etag)) return notModified(etag)
  return new Response(null, { status: 200, headers: { ETag: etag } })
}
