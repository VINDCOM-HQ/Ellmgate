import catalog from "../../../../packages/sdk/contract/v1/route-catalog.json"

const EXCHANGE_DIR = new URL("../../../../packages/sdk/contract/v1/exchanges/", import.meta.url)

export interface RecordedExchange {
  operationId: string
  request: {
    headers?: Record<string, string>
    pathParams?: Record<string, string>
    query?: Record<string, string>
    body?: unknown
  }
  response: { status: number; headers?: Record<string, string>; body?: unknown }
}

interface CatalogRoute {
  method: string
  path: string
  operationId: string
}

async function loadExchanges(): Promise<ReadonlyMap<string, RecordedExchange>> {
  const names = [...new Bun.Glob("*.json").scanSync({ cwd: Bun.fileURLToPath(EXCHANGE_DIR) })]
  const entries = await Promise.all(
    names.map(
      async (name) =>
        [
          name.replace(/\.json$/, ""),
          (await Bun.file(new URL(name, EXCHANGE_DIR)).json()) as RecordedExchange,
        ] as const,
    ),
  )
  return new Map(entries)
}

const EXCHANGES = await loadExchanges()

export function recordedExchange(operationId: string, name: string): RecordedExchange {
  const exchange = EXCHANGES.get(`${operationId}.${name}`)
  if (!exchange) throw new Error(`no recorded exchange ${operationId}.${name}`)
  return exchange
}

const ROUTES: readonly CatalogRoute[] = (catalog as { routes: CatalogRoute[] }).routes

function matches(template: string, pathname: string): boolean {
  const expected = template.split("/")
  const actual = pathname.split("/")
  if (expected.length !== actual.length) return false
  return expected.every((segment, index) => {
    const value = actual.at(index) ?? ""
    return segment.startsWith("{") ? value.length > 0 : segment === value
  })
}

export function operationOf(method: string, pathname: string): string | undefined {
  const candidates = ROUTES.filter((route) => route.method === method)
  const exact = candidates.find((route) => route.path === pathname)
  return (exact ?? candidates.find((route) => matches(route.path, pathname)))?.operationId
}

export function replay(exchange: RecordedExchange): Response {
  const headers = { "content-type": "application/json", ...exchange.response.headers }
  if (exchange.response.body === undefined) return new Response(null, { status: exchange.response.status, headers })
  return new Response(JSON.stringify(exchange.response.body), { status: exchange.response.status, headers })
}
