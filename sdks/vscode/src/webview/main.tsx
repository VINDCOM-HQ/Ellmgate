import { render } from "preact"
import { App } from "./app"
import "./fonts.css"
import "./theme.css"
import "./styles.css"
import { syncVscodeAppearance } from "./vscode-appearance"

const appearance = syncVscodeAppearance(document)

const root = document.getElementById("root")
if (root) render(<App onSigningIn={appearance.setSigningIn} />, root)
