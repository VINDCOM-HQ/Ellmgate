import { describe, expect, it } from "bun:test"
import { isWorkflowYamlPath, yamlFileCommentSpans } from "./workflow-run"

const WORKFLOW = ".github/workflows/ci.yml"

function texts(source: string, path = WORKFLOW): string[] {
  return yamlFileCommentSpans(source, path).map((span) => span.text)
}

function located(source: string, path = WORKFLOW): string[] {
  return yamlFileCommentSpans(source, path).map((span) => source.slice(span.start, span.end))
}

describe("isWorkflowYamlPath", () => {
  it("matches workflows and composite actions only", () => {
    expect(isWorkflowYamlPath(".github/workflows/ci.yml")).toBe(true)
    expect(isWorkflowYamlPath(".github/workflows/ci.yaml")).toBe(true)
    expect(isWorkflowYamlPath(".github/actions/setup/action.yml")).toBe(true)
    expect(isWorkflowYamlPath("action.yaml")).toBe(true)
    expect(isWorkflowYamlPath("docker-compose.yml")).toBe(false)
    expect(isWorkflowYamlPath(".github/workflows/nested/ci.yml")).toBe(false)
  })
})

describe("workflow run blocks", () => {
  const workflow = [
    "jobs:",
    "  build:",
    "    steps:",
    "      - name: Build",
    "        run: |",
    "          # explain the build",
    '          echo "${{ github.sha }}" # trailing',
    '          echo "#not" ${#var}',
    "          cat <<EOF",
    "          # heredoc body",
    "          EOF",
    "      - run: echo hi # yaml comment",
  ].join("\n")

  it("lexes run block bodies as shell and maps spans back to the file", () => {
    expect(located(workflow)).toEqual(["# explain the build", "# trailing", "# yaml comment"])
  })

  it("lexes run blocks only in workflow and action files", () => {
    expect(texts(workflow, "deploy/compose.yml")).toEqual(["# yaml comment"])
  })

  it("ignores block scalars under other keys", () => {
    const source = "steps:\n  - with:\n      script: |\n        # javascript body\n"
    expect(texts(source)).toEqual([])
  })

  it("lexes pwsh steps as PowerShell, before or after the run key", () => {
    const before = "steps:\n  - shell: pwsh\n    run: |\n      <# block #>\n      Write-Output '#'\n"
    const after = "steps:\n  - run: |\n      Write-Output 1 # note\n    shell: pwsh\n"
    expect(texts(before)).toEqual(["<# block #>"])
    expect(texts(after)).toEqual(["# note"])
  })

  it("lexes python steps as Python and skips run blocks of other shells", () => {
    const python =
      'steps:\n  - shell: python\n    run: |\n      # python comment\n      print("#not") # trailing\n      """# docstring"""\n'
    expect(texts(python)).toEqual(["# python comment", "# trailing"])
    const perl = "steps:\n  - shell: perl {0}\n    run: |\n      # perl comment\n"
    expect(texts(perl)).toEqual([])
  })

  it("does not take the shell of a neighbouring step", () => {
    const source = ["steps:", "  - shell: python", "    run: print(1)", "  - run: |", "      # bash comment"].join("\n")
    expect(texts(source)).toEqual(["# bash comment"])
  })
})
