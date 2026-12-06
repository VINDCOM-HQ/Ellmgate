import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

const LICENCE_NAME = /^(licen[cs]e|copying|unlicen[cs]e|copyright|ofl)([-._][^/]*)?$/i
const NOTICE_NAME = /^notice([-._][^/]*)?$/i
const CODE_EXTENSION = /\.(js|cjs|mjs|ts|d\.ts|json|rs|html|py|sh|map)$/i
const COPYRIGHT_LINE =
  /^\s*(copyright\b(?!\s+(notice|notices|license|licence|and|owner|owners|holder|holders|statement|law|laws|protection|or|to|in|is|of|the|interest)\b)|\(c\)\s*(\d{4}|copyright)|©)/i
const TEMPLATE_PLACEHOLDER = /\[yyyy\]|\{yyyy\}|<year>/i
const APACHE_START = "TERMS AND CONDITIONS FOR USE"
const APACHE_END = "END OF TERMS AND CONDITIONS"

function isCopyrightLine(line: string): boolean {
  return COPYRIGHT_LINE.test(line) && !TEMPLATE_PLACEHOLDER.test(line)
}

export type LicenceFile = { readonly name: string; readonly text: string }

export function normaliseText(text: string): string {
  return text
    .replace(/^﻿/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "")
}

function readTextFile(file: string): string {
  return normaliseText(readFileSync(file, "utf8"))
}

function listFiles(dir: string, pattern: RegExp): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => pattern.test(name) && !CODE_EXTENSION.test(name))
    .filter((name) => statSync(path.join(dir, name)).isFile())
    .sort()
}

export function licenceFilesIn(dir: string, declared: string): LicenceFile[] {
  const named = listFiles(dir, LICENCE_NAME).map((name) => ({ name, text: readTextFile(path.join(dir, name)) }))
  if (declared === "" || named.some((file) => path.join(dir, file.name) === declared)) return named
  return existsSync(declared) ? [{ name: path.basename(declared), text: readTextFile(declared) }, ...named] : named
}

export function noticeFilesIn(dir: string): LicenceFile[] {
  return listFiles(dir, NOTICE_NAME).map((name) => ({ name, text: readTextFile(path.join(dir, name)) }))
}

export type SplitLicence = { readonly copyrights: readonly string[]; readonly body: string }

export function splitCopyright(text: string): SplitLicence {
  const lines = text.split("\n")
  const copyrights = lines.filter(isCopyrightLine).map((line) => line.trim())
  const body = normaliseText(
    lines
      .filter((line) => !isCopyrightLine(line))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n"),
  )
  return { copyrights, body }
}

export function bodyKey(body: string): string {
  const end = body.indexOf(APACHE_END)
  const start = body.indexOf(APACHE_START)
  const apache = /^\s*apache license/i.test(body) && start !== -1 && end > start
  const terms = apache ? body.slice(start, end) : body
  return terms
    .replace(/\s+/g, " ")
    .replace(/[^a-z0-9 ]/gi, "")
    .trim()
    .toLowerCase()
}

const OPERATORS = new Set(["AND", "OR", "WITH"])

export function licenceIds(expression: string): string[] {
  const tokens = expression
    .replace(/[()]/g, " ")
    .replace(/\//g, " OR ")
    .split(/\s+/)
    .filter((token) => token !== "" && !OPERATORS.has(token.toUpperCase()))
  return [...new Set(tokens)]
}

export type TemplateReader = (id: string) => string | undefined

export function templateReader(dir: string): TemplateReader {
  return (id) => {
    const file = path.join(dir, `${id}.txt`)
    return existsSync(file) ? readTextFile(file) : undefined
  }
}
