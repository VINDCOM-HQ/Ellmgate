import { defineRouteMiddleware } from "@astrojs/starlight/route-data"
import site from "../config.mjs"
import { withSearchMetadata } from "./lib/search-metadata"
import { currentTrail } from "./lib/sidebar-trail"

export const onRequest = defineRouteMiddleware((context) => {
  const route = context.locals.starlightRoute
  const head = withSearchMetadata(route.head, site, {
    title: route.entry.data.title,
    trail: currentTrail(route.sidebar),
  })
  route.head = [...head]
})
