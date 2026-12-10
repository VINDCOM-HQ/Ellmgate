import { serveExtensionEndpoint } from "#lib/server/console-extension-endpoint.ts"
import type { RequestHandler } from "./$types"

const serve: RequestHandler = (event) => serveExtensionEndpoint(event)

export const GET = serve
export const POST = serve
export const PUT = serve
export const PATCH = serve
export const DELETE = serve
