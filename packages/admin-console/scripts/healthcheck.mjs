import { request as requestHttp } from "node:http"
import { request as requestHttps } from "node:https"
import { isIP } from "node:net"
import { dirname, resolve } from "node:path"
import { checkServerIdentity } from "node:tls"
import { fileURLToPath } from "node:url"
import { nativeConsoleTls, readConsoleTlsCa } from "./console-tls.mjs"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"

function probe(env) {
  const tls = nativeConsoleTls(env)
  const options = {
    hostname: env.HOST === "::" || env.HOST === "::1" ? "::1" : "127.0.0.1",
    port: Number(env.PORT || "3000"),
    path: "/health",
    signal: AbortSignal.timeout(4_000),
  }
  const request = tls ? requestHttps : requestHttp
  if (tls) {
    Object.assign(options, {
      ca: readConsoleTlsCa(tls.ca),
      servername: isIP(tls.hostname) ? "" : tls.hostname,
      rejectUnauthorized: true,
      checkServerIdentity: (_hostname, certificate) => checkServerIdentity(tls.hostname, certificate),
    })
  }
  return new Promise((accept, reject) => {
    const req = request(options, (response) => {
      response.resume()
      accept(response.statusCode === 200)
    })
    req.once("error", reject)
    req.end()
  })
}

try {
  hydratePackageDotenvFromDisk(resolve(dirname(fileURLToPath(import.meta.url)), ".."))
  if (!(await probe(process.env))) process.exitCode = 1
} catch {
  process.exitCode = 1
}
