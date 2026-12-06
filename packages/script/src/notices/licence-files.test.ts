import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { bodyKey, licenceFilesIn, licenceIds, noticeFilesIn, normaliseText, splitCopyright } from "./licence-files"

describe("splitCopyright", () => {
  it("moves copyright lines out of the body", () => {
    const split = splitCopyright("MIT License\n\nCopyright (c) 2020 Alice\n© 2021 Bob\n\nPermission is hereby granted")
    expect(split.copyrights).toEqual(["Copyright (c) 2020 Alice", "© 2021 Bob"])
    expect(split.body).toBe("MIT License\n\nPermission is hereby granted")
  })

  it("keeps licence wording that merely starts with the word copyright", () => {
    const text =
      "copyright notice that is included in or attached to the work\n(c) You must retain\nCopyright [yyyy] [name]"
    expect(splitCopyright(text).copyrights).toEqual([])
  })
})

describe("bodyKey", () => {
  it("treats Apache texts that differ only in the header link or appendix as one", () => {
    const terms =
      "TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION\n1. Definitions.\nEND OF TERMS AND CONDITIONS"
    const first = `Apache License\nhttp://www.apache.org/licenses/\n${terms}\nAPPENDIX one`
    const second = `                 Apache License\nhttps://www.apache.org/licenses/LICENSE-2.0\n${terms}`
    expect(bodyKey(first)).toBe(bodyKey(second))
  })

  it("ignores wrapping and punctuation differences only", () => {
    expect(bodyKey("Permission is\n  granted.")).toBe(bodyKey("Permission is granted"))
    expect(bodyKey("Permission is granted")).not.toBe(bodyKey("Permission is refused"))
  })
})

describe("licenceIds", () => {
  it("reads SPDX expressions and the legacy slash form", () => {
    expect(licenceIds("(MIT OR Apache-2.0) AND Unicode-3.0")).toEqual(["MIT", "Apache-2.0", "Unicode-3.0"])
    expect(licenceIds("MIT/Apache-2.0")).toEqual(["MIT", "Apache-2.0"])
    expect(licenceIds("Apache-2.0 WITH LLVM-exception")).toEqual(["Apache-2.0", "LLVM-exception"])
  })
})

describe("licence and notice files", () => {
  let dir: ScratchDir | undefined
  let scratch = ""

  beforeEach(async () => {
    dir = await createScratchDir("ellmgate-notices-files")
    scratch = dir.path
  })

  afterEach(async () => {
    await removeScratchDir(dir)
    dir = undefined
  })

  it("finds licence files by name, skips code and normalises line endings", async () => {
    await writeFile(path.join(scratch, "LICENSE-MIT"), "﻿MIT\r\nCopyright 2020 A  \r\n")
    await writeFile(path.join(scratch, "LICENSE-APACHE"), "Apache")
    await writeFile(path.join(scratch, "license.js"), "module.exports = 1")
    await writeFile(path.join(scratch, "NOTICE"), "Notice text")
    await mkdir(path.join(scratch, "licenses"))
    const files = licenceFilesIn(scratch, "")
    expect(files.map((file) => file.name)).toEqual(["LICENSE-APACHE", "LICENSE-MIT"])
    expect(files[1]?.text).toBe("MIT\nCopyright 2020 A")
    expect(noticeFilesIn(scratch).map((file) => file.text)).toEqual(["Notice text"])
  })

  it("includes a declared licence file kept elsewhere", async () => {
    await mkdir(path.join(scratch, "crate"))
    await writeFile(path.join(scratch, "TERMS.txt"), "Custom terms")
    const files = licenceFilesIn(path.join(scratch, "crate"), path.join(scratch, "TERMS.txt"))
    expect(files).toEqual([{ name: "TERMS.txt", text: "Custom terms" }])
  })

  it("trims blank edges", () => {
    expect(normaliseText("\n\nbody\n\n")).toBe("body")
  })
})
