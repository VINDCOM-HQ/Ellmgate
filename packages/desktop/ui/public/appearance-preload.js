;(function () {
  var schemes = ["system", "light", "dark"]
  var palettes = ["dusk", "aqua", "amber", "contrast"]
  var scheme = "system"
  var palette = "dusk"
  function parse(raw) {
    try {
      var value = JSON.parse(raw)
      return value && typeof value === "object" ? value : null
    } catch (error) {
      return null
    }
  }
  try {
    var saved = parse(localStorage.getItem("ellmgate-appearance"))
    if (saved) {
      if (schemes.indexOf(saved.scheme) !== -1) scheme = saved.scheme
      if (palettes.indexOf(saved.palette) !== -1) palette = saved.palette
    }
  } catch (error) {
    scheme = "system"
    palette = "dusk"
  }
  var dark = scheme === "dark" || (scheme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches)
  var mode = dark ? "dark" : "light"
  var root = document.documentElement
  root.classList.toggle("dark", dark)
  root.dataset.theme = mode
  root.dataset.colorScheme = mode
  root.dataset.palette = palette
  root.style.colorScheme = mode
})()
