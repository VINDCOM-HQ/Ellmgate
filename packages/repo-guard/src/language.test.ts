import { describe, expect, it } from "bun:test"
import { languageOf, languageOfShebang, shebangInterpreter } from "./language"

describe("shebang detection", () => {
  it("reads the interpreter by its base name from any folder", () => {
    for (const line of [
      "#!/bin/sh",
      "#!/usr/bin/bash",
      "#!/usr/local/bin/bash",
      "#!/opt/homebrew/bin/zsh",
      "#! /bin/dash -e",
      "#!/bin/ksh\r",
    ]) {
      expect({ line, language: languageOfShebang(line) }).toEqual({ line, language: "shell" })
    }
  })

  it("follows env to the program it runs, past -S and other options and variable assignments", () => {
    expect(shebangInterpreter("#!/usr/bin/env bash")).toBe("bash")
    expect(shebangInterpreter("#!/usr/bin/env -S bash -euo pipefail")).toBe("bash")
    expect(shebangInterpreter("#!/usr/bin/env -i LANG=C /usr/local/bin/zsh")).toBe("zsh")
    expect(languageOfShebang("#!/usr/bin/env -S python3 -I")).toBe("python")
    expect(shebangInterpreter("#!/usr/bin/env")).toBeNull()
  })

  it("strips a UTF-8 byte order mark before the shebang", () => {
    expect(languageOfShebang("﻿#!/bin/bash")).toBe("shell")
    expect(languageOfShebang("﻿#!/usr/bin/env python3")).toBe("python")
  })

  it("does not take a similar name for a shell or a line without a shebang", () => {
    expect(languageOfShebang("#!/usr/bin/fish")).toBe("other")
    expect(languageOfShebang("#!/usr/bin/bashful")).toBe("other")
    expect(languageOfShebang("#!/usr/bin/env node")).toBe("other")
    expect(languageOfShebang("# bash")).toBe("other")
    expect(languageOfShebang("")).toBe("other")
    expect(shebangInterpreter("#!")).toBeNull()
  })

  it("uses the shebang only for extensionless files", () => {
    expect(languageOf("scripts/run", "#!/usr/local/bin/bash")).toBe("shell")
    expect(languageOf("scripts/run.md", "#!/usr/local/bin/bash")).not.toBe("shell")
  })
})
