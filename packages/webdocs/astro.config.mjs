// @ts-check
import { defineConfig } from "astro/config"
import starlight from "@astrojs/starlight"
import sitemap from "@astrojs/sitemap"
import { rehypeHeadingIds, unified } from "@astrojs/markdown-remark"
import rehypeAutolinkHeadings from "rehype-autolink-headings"
import { rehypeTrailingSlash } from "./src/lib/trailing-slash.ts"
import site, { shareImageUrl } from "./config.mjs"
import { sidebar } from "./sidebar.mjs"

const shareImage = shareImageUrl()

export default defineConfig({
  site: site.url,
  base: site.base,
  output: "static",
  redirects: {
    "/web-app": "/webui/getting-started/",
    "/configure/themes": "/tui/themes-and-customization/",
    "/vscode/community-setup": "/vscode/enterprise-login/",
  },
  devToolbar: {
    enabled: false,
  },
  server: {
    host: "0.0.0.0",
  },
  markdown: {
    processor: unified({
      rehypePlugins: [rehypeHeadingIds, [rehypeAutolinkHeadings, { behavior: "wrap" }], rehypeTrailingSlash],
    }),
  },
  vite: {
    ssr: {
      external: ["satteri"],
    },
  },
  integrations: [
    starlight({
      title: "Ellmgate",
      description: "Documentation for Ellmgate, the self-hosted enterprise AI agent platform.",
      defaultLocale: "root",
      locales: { root: { label: "English", lang: "en-AU" } },
      routeMiddleware: "./src/route-data.ts",
      favicon: "/favicon.svg",
      head: [
        { tag: "link", attrs: { rel: "icon", href: `${site.base}/favicon.ico`, sizes: "32x32" } },
        {
          tag: "link",
          attrs: { rel: "apple-touch-icon", sizes: "180x180", href: `${site.base}/apple-touch-icon.png` },
        },
        { tag: "meta", attrs: { property: "og:image", content: shareImage } },
        { tag: "meta", attrs: { property: "og:image:type", content: site.shareImage.type } },
        { tag: "meta", attrs: { property: "og:image:width", content: String(site.shareImage.width) } },
        { tag: "meta", attrs: { property: "og:image:height", content: String(site.shareImage.height) } },
        { tag: "meta", attrs: { property: "og:image:alt", content: site.shareImage.alt } },
        { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
        { tag: "meta", attrs: { name: "twitter:image", content: shareImage } },
        { tag: "meta", attrs: { name: "twitter:image:alt", content: site.shareImage.alt } },
      ],
      lastUpdated: true,
      disable404Route: true,
      pagination: true,
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      expressiveCode: {
        themes: ["github-dark", "github-light"],
        styleOverrides: {
          borderRadius: "0.5rem",
          codeFontFamily: "var(--type-mono)",
          uiFontFamily: "var(--type-sans)",
        },
      },
      social: [
        { icon: "github", label: "GitHub", href: site.github },
        { icon: "discord", label: "Discord", href: site.discord },
        { icon: "linkedin", label: "LinkedIn", href: site.linkedin },
      ],
      markdown: {
        headingLinks: false,
      },
      customCss: [
        "@fontsource-variable/inter",
        "@fontsource/space-grotesk/500.css",
        "@fontsource/space-grotesk/600.css",
        "@fontsource/space-grotesk/700.css",
        "@fontsource/ibm-plex-mono/400.css",
        "@fontsource/ibm-plex-mono/500.css",
        "@ellmgate-ai/ui/styles/brand",
        "../ui/src/theme/roles.css",
        "./src/styles/palette.css",
        "./src/styles/layout.css",
        "./src/styles/chrome.css",
        "./src/styles/content.css",
        "./src/styles/navigation.css",
        "./src/styles/components.css",
      ],
      logo: {
        light: "./src/assets/logo-light.svg",
        dark: "./src/assets/logo-dark.svg",
        replacesTitle: false,
      },
      sidebar,
      components: {
        Footer: "./src/components/Footer.astro",
        SocialIcons: "./src/components/SocialIcons.astro",
        PageTitle: "./src/components/PageTitle.astro",
        Sidebar: "./src/components/Sidebar.astro",
      },
    }),
    sitemap(),
  ],
})
