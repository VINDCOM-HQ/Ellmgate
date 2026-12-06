import ts from "typescript"
import type { AnalyzedFile } from "../analysis"
import { parseTs } from "../lex/ts-comments"
import type { Finding } from "../types"
import { finding, type FileRule } from "./rule"

const BUILD_INPUT_ARGS: ReadonlySet<string> = new Set([
  "ELLMGATE_VERSION",
  "TARGETPLATFORM",
  "TARGETOS",
  "TARGETARCH",
  "TARGETVARIANT",
  "BUILDPLATFORM",
  "BUILDOS",
  "BUILDARCH",
  "BUILDVARIANT",
])

const RUST_BUILD_INPUTS: ReadonlySet<string> = new Set([
  "OUT_DIR",
  "ELLMGATE_VERSION",
  "ELLMGATE_BUILD_COMMIT",
  "ELLMGATE_BUILD_DATE",
])

const NOT_CONTAINER_IMAGES: readonly string[] = ["packages/desktop/", "sdks/"]

const DOCKER_ARG = /^ARG\s+([A-Za-z_][A-Za-z0-9_]*)/
const DOCKER_ENV = /^ENV\s/
const DOCKER_REFERENCE = /\$\{?([A-Za-z_][A-Za-z0-9_]*)/g
const RUST_ENV_READ = /\b(?:option_)?env!\s*\(\s*"([A-Za-z0-9_]+)"/g
const STATIC_ENV_MODULE = /^\$env\/static\//
const VITE_SETTING = /^VITE_/

const SETTINGS_RULE =
  "deployment settings come from the container environment at start-up, supplied by Docker Compose, never from the build"

type Hit = { readonly pos: number; readonly message: string }

function dockerInstructions(text: string): readonly { readonly line: number; readonly text: string }[] {
  const instructions: { line: number; text: string }[] = []
  const lines = text.split(/\r?\n/)
  let current: { line: number; text: string } | null = null
  for (const [index, raw] of lines.entries()) {
    const trimmed = raw.trim()
    if (current === null && (trimmed === "" || trimmed.startsWith("#"))) continue
    const continues = trimmed.endsWith("\\")
    const body = continues ? trimmed.slice(0, -1) : trimmed
    current =
      current === null ? { line: index + 1, text: body } : { line: current.line, text: `${current.text} ${body}` }
    if (!continues) {
      instructions.push(current)
      current = null
    }
  }
  if (current !== null) instructions.push(current)
  return instructions
}

function dockerfileFindings(file: AnalyzedFile): Finding[] {
  return dockerInstructions(file.text).flatMap((instruction) => {
    const arg = DOCKER_ARG.exec(instruction.text)
    if (arg?.[1] !== undefined && !BUILD_INPUT_ARGS.has(arg[1])) {
      return [
        finding("runtime-config", file, {
          line: instruction.line,
          message: `build argument ${arg[1]} would bake a value into the image; ${SETTINGS_RULE}`,
          match: instruction.text,
        }),
      ]
    }
    if (!DOCKER_ENV.test(instruction.text)) return []
    const copied = [...instruction.text.matchAll(DOCKER_REFERENCE)]
      .map((match) => match[1] ?? "")
      .filter((name) => !BUILD_INPUT_ARGS.has(name))
    if (copied.length === 0) return []
    return [
      finding("runtime-config", file, {
        line: instruction.line,
        message: `ENV copies ${copied.join(", ")} into the image; ${SETTINGS_RULE}`,
        match: instruction.text,
      }),
    ]
  })
}

function isImportMetaEnv(node: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "env" &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  )
}

function viteSettingName(node: ts.Node): string | null {
  if (ts.isPropertyAccessExpression(node) && isImportMetaEnv(node.expression)) {
    return VITE_SETTING.test(node.name.text) ? node.name.text : null
  }
  if (ts.isElementAccessExpression(node) && isImportMetaEnv(node.expression)) {
    const key = node.argumentExpression
    return ts.isStringLiteralLike(key) && VITE_SETTING.test(key.text) ? key.text : null
  }
  return null
}

function hitFor(node: ts.Node, sourceFile: ts.SourceFile): Hit | null {
  const pos = node.getStart(sourceFile)
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    const module = node.moduleSpecifier.text
    return STATIC_ENV_MODULE.test(module)
      ? { pos, message: `${module} compiles settings into the build; use $env/dynamic, because ${SETTINGS_RULE}` }
      : null
  }
  const setting = viteSettingName(node)
  return setting === null
    ? null
    : {
        pos,
        message: `import.meta.env.${setting} is compiled into the bundle; read it at runtime, because ${SETTINGS_RULE}`,
      }
}

function tsHits(source: string, fileName: string): Hit[] {
  const sourceFile = parseTs(source, fileName)
  const hits: Hit[] = []
  const stack: ts.Node[] = [sourceFile]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === undefined) break
    const hit = hitFor(node, sourceFile)
    if (hit) hits.push(hit)
    ts.forEachChild(node, (child) => {
      stack.push(child)
    })
  }
  return hits.sort((left, right) => left.pos - right.pos)
}

function tsFindings(file: AnalyzedFile, source: string, fileName: string, offset: number): Finding[] {
  return tsHits(source, fileName).map((hit) =>
    finding("runtime-config", file, {
      line: file.lineOf(offset + hit.pos),
      message: hit.message,
      match: file.text.slice(offset + hit.pos, offset + hit.pos + 60).split("\n")[0] ?? "",
    }),
  )
}

function rustFindings(file: AnalyzedFile): Finding[] {
  return [...file.text.matchAll(RUST_ENV_READ)].flatMap((match) => {
    const name = match[1] ?? ""
    if (name.startsWith("CARGO_") || RUST_BUILD_INPUTS.has(name)) return []
    return [
      finding("runtime-config", file, {
        line: file.lineOf(match.index ?? 0),
        message: `${name} is compiled into the binary; read it from the environment at start-up, because ${SETTINGS_RULE}`,
        match: match[0],
      }),
    ]
  })
}

function appliesTo(file: AnalyzedFile): boolean {
  return !file.isTest && !NOT_CONTAINER_IMAGES.some((prefix) => file.path.startsWith(prefix))
}

export const runtimeConfig: FileRule = {
  id: "runtime-config",
  communityOnly: false,
  needsText: true,
  check: (file) => {
    if (file.language === "dockerfile") return dockerfileFindings(file)
    if (!appliesTo(file)) return []
    if (file.language === "ts") return tsFindings(file, file.text, file.path, 0)
    if (file.language === "rust") return rustFindings(file)
    if (file.language !== "svelte") return []
    return (file.svelte()?.scripts ?? []).flatMap((script) =>
      tsFindings(
        file,
        file.text.slice(script.start, script.end),
        script.typescript ? `${file.path}.ts` : `${file.path}.js`,
        script.start,
      ),
    )
  },
}
