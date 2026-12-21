;(function () {
  var palettes = ["dusk", "aqua", "amber", "indigo", "rose", "contrast"]
  var schemes = ["system", "light", "dark"]
  var choice = { theme: "system", light: "dusk-light", dark: "dusk-dark" }
  function parse(raw) {
    try {
      var value = JSON.parse(raw)
      return value && typeof value === "object" && !Array.isArray(value) ? value : null
    } catch (error) {
      return null
    }
  }
  function inMode(value, mode) {
    if (typeof value !== "string") return false
    var cut = value.lastIndexOf("-")
    return palettes.indexOf(value.slice(0, cut)) !== -1 && value.slice(cut + 1) === mode
  }
  function fromLegacy(saved) {
    var family = palettes.indexOf(saved.palette) !== -1 ? saved.palette : "dusk"
    var scheme = schemes.indexOf(saved.scheme) !== -1 ? saved.scheme : "system"
    return {
      theme: scheme === "system" ? "system" : family + "-" + scheme,
      light: family + "-light",
      dark: family + "-dark",
    }
  }
  function fromSaved(saved) {
    var next = {
      theme: "system",
      light: inMode(saved.light, "light") ? saved.light : "dusk-light",
      dark: inMode(saved.dark, "dark") ? saved.dark : "dusk-dark",
    }
    if (inMode(saved.theme, "light")) next.light = saved.theme
    if (inMode(saved.theme, "dark")) next.dark = saved.theme
    if (inMode(saved.theme, "light") || inMode(saved.theme, "dark")) next.theme = saved.theme
    return next
  }
  try {
    var saved = parse(localStorage.getItem("ellmgate-appearance"))
    if (saved) choice = "theme" in saved ? fromSaved(saved) : fromLegacy(saved)
  } catch (error) {
    choice = { theme: "system", light: "dusk-light", dark: "dusk-dark" }
  }
  var theme = choice.theme
  if (theme === "system") {
    theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? choice.dark : choice.light
  }
  var cut = theme.lastIndexOf("-")
  var mode = theme.slice(cut + 1)
  var root = document.documentElement
  root.classList.toggle("dark", mode === "dark")
  root.dataset.theme = mode
  root.dataset.colorScheme = mode
  root.dataset.palette = theme.slice(0, cut)
  root.style.colorScheme = mode
})()
