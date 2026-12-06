import { WebuiContainer } from "./container-start"

process.exit(await WebuiContainer.main(process.argv.slice(2), process.env))
