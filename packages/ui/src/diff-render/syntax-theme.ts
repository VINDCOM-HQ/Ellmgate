import { registerCustomTheme, type ThemeRegistrationResolved } from "@pierre/diffs"

export const SYNTAX_THEME = "Ellmgate"

type Rule = { readonly scopes: readonly string[]; readonly color: string; readonly style?: string }

const role = (name: string) => `var(--code-${name})`

const rules: readonly Rule[] = [
  { scopes: ["comment", "punctuation.definition.comment", "string.comment"], color: role("comment"), style: "italic" },
  { scopes: ["keyword", "storage", "storage.type", "storage.modifier"], color: role("keyword") },
  { scopes: ["keyword.operator", "storage.type.function.arrow"], color: role("operator") },
  { scopes: ["string", "punctuation.definition.string", "markup.inline.raw"], color: role("string") },
  { scopes: ["string.regexp", "source.regexp", "constant.character.escape"], color: role("regexp") },
  { scopes: ["constant.numeric", "constant.language"], color: role("number") },
  { scopes: ["constant", "variable.other.constant", "support.constant", "variable.language"], color: role("constant") },
  { scopes: ["entity.name.type", "entity.name.class", "support.type", "support.class"], color: role("type") },
  { scopes: ["entity.name.function", "support.function", "meta.function-call"], color: role("function") },
  { scopes: ["entity.name.tag"], color: role("keyword") },
  {
    scopes: ["entity.other.attribute-name", "meta.property-name", "support.type.property-name"],
    color: role("property"),
  },
  { scopes: ["variable.other.property", "variable.other.object.property"], color: role("property") },
  { scopes: ["variable", "variable.parameter", "support.variable"], color: role("variable") },
  { scopes: ["punctuation", "meta.brace", "meta.delimiter"], color: role("punctuation") },
  { scopes: ["markup.heading", "markup.heading entity.name"], color: role("function"), style: "bold" },
  { scopes: ["markup.bold"], color: role("text"), style: "bold" },
  { scopes: ["markup.italic"], color: role("text"), style: "italic" },
  { scopes: ["markup.quote"], color: role("comment") },
  { scopes: ["markup.underline.link", "string.other.link"], color: role("function"), style: "underline" },
  { scopes: ["markup.inserted", "punctuation.definition.inserted"], color: "var(--diff-add)" },
  { scopes: ["markup.deleted", "punctuation.definition.deleted"], color: "var(--diff-delete)" },
  { scopes: ["meta.diff.range", "meta.diff.header"], color: role("comment"), style: "bold" },
  { scopes: ["invalid", "invalid.illegal", "message.error"], color: "var(--destructive)" },
]

const semantic: Record<string, string> = {
  comment: role("comment"),
  string: role("string"),
  number: role("number"),
  regexp: role("regexp"),
  keyword: role("keyword"),
  variable: role("variable"),
  parameter: role("variable"),
  property: role("property"),
  function: role("function"),
  method: role("function"),
  type: role("type"),
  class: role("type"),
  interface: role("type"),
  namespace: role("type"),
  enumMember: role("constant"),
  "variable.constant": role("constant"),
}

export function buildSyntaxTheme(): ThemeRegistrationResolved {
  return {
    name: SYNTAX_THEME,
    type: "dark",
    fg: role("text"),
    bg: "transparent",
    colors: {
      "editor.background": "transparent",
      "editor.foreground": role("text"),
      "gitDecoration.addedResourceForeground": "var(--diff-add)",
      "gitDecoration.deletedResourceForeground": "var(--diff-delete)",
    },
    settings: [],
    tokenColors: rules.map((rule) => ({
      scope: [...rule.scopes],
      settings: { foreground: rule.color, ...(rule.style ? { fontStyle: rule.style } : {}) },
    })),
    semanticHighlighting: true,
    semanticTokenColors: semantic,
  }
}

registerCustomTheme(SYNTAX_THEME, () => Promise.resolve(buildSyntaxTheme()))
