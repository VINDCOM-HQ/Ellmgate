import { Link, Style } from "@solidjs/meta"
import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"
import plexMono from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2"
import spaceGroteskMedium from "@fontsource/space-grotesk/files/space-grotesk-latin-500-normal.woff2"
import spaceGroteskSemibold from "@fontsource/space-grotesk/files/space-grotesk-latin-600-normal.woff2"
import spaceGroteskBold from "@fontsource/space-grotesk/files/space-grotesk-latin-700-normal.woff2"
import plexMonoMedium from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2"
import plexMonoBold from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-700-normal.woff2"
import cascadiaCode from "@fontsource/cascadia-code/files/cascadia-code-latin-400-normal.woff2"
import cascadiaCodeBold from "@fontsource/cascadia-code/files/cascadia-code-latin-700-normal.woff2"
import firaCode from "@fontsource/fira-code/files/fira-code-latin-400-normal.woff2"
import firaCodeBold from "@fontsource/fira-code/files/fira-code-latin-700-normal.woff2"
import inconsolata from "@fontsource/inconsolata/files/inconsolata-latin-400-normal.woff2"
import inconsolataBold from "@fontsource/inconsolata/files/inconsolata-latin-700-normal.woff2"
import intelOneMono from "@fontsource/intel-one-mono/files/intel-one-mono-latin-400-normal.woff2"
import intelOneMonoBold from "@fontsource/intel-one-mono/files/intel-one-mono-latin-700-normal.woff2"
import iosevka from "@fontsource/iosevka/files/iosevka-latin-400-normal.woff2"
import iosevkaBold from "@fontsource/iosevka/files/iosevka-latin-700-normal.woff2"
import jetbrainsMono from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2"
import jetbrainsMonoBold from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2"
import robotoMono from "@fontsource/roboto-mono/files/roboto-mono-latin-400-normal.woff2"
import robotoMonoBold from "@fontsource/roboto-mono/files/roboto-mono-latin-700-normal.woff2"
import sourceCodePro from "@fontsource/source-code-pro/files/source-code-pro-latin-400-normal.woff2"
import sourceCodeProBold from "@fontsource/source-code-pro/files/source-code-pro-latin-700-normal.woff2"
import ubuntuMono from "@fontsource/ubuntu-mono/files/ubuntu-mono-latin-400-normal.woff2"
import ubuntuMonoBold from "@fontsource/ubuntu-mono/files/ubuntu-mono-latin-700-normal.woff2"

type Face = {
  readonly family: string
  readonly url: string
  readonly weight: string
  readonly format?: string
}

type Fallback = {
  readonly family: string
  readonly local: string
}

export const BUNDLED_MONO_FONTS = [
  { family: "JetBrains Mono", regular: jetbrainsMono, bold: jetbrainsMonoBold },
  { family: "Fira Code", regular: firaCode, bold: firaCodeBold },
  { family: "Cascadia Code", regular: cascadiaCode, bold: cascadiaCodeBold },
  { family: "Source Code Pro", regular: sourceCodePro, bold: sourceCodeProBold },
  { family: "Inconsolata", regular: inconsolata, bold: inconsolataBold },
  { family: "Roboto Mono", regular: robotoMono, bold: robotoMonoBold },
  { family: "Ubuntu Mono", regular: ubuntuMono, bold: ubuntuMonoBold },
  { family: "Intel One Mono", regular: intelOneMono, bold: intelOneMonoBold },
  { family: "Iosevka", regular: iosevka, bold: iosevkaBold },
] as const

const regularAndBold = (font: (typeof BUNDLED_MONO_FONTS)[number]): Face[] => [
  { family: font.family, url: font.regular, weight: "400" },
  { family: font.family, url: font.bold, weight: "700" },
]

const faces: Face[] = [
  { family: "Inter", url: inter, weight: "100 900", format: "woff2-variations" },
  { family: "Space Grotesk", url: spaceGroteskMedium, weight: "500" },
  { family: "Space Grotesk", url: spaceGroteskSemibold, weight: "600" },
  { family: "Space Grotesk", url: spaceGroteskBold, weight: "700" },
  { family: "IBM Plex Mono", url: plexMono, weight: "400" },
  { family: "IBM Plex Mono", url: plexMonoMedium, weight: "500" },
  { family: "IBM Plex Mono", url: plexMonoBold, weight: "700" },
  ...BUNDLED_MONO_FONTS.flatMap(regularAndBold),
]

const fallbacks: Fallback[] = [
  { family: "Inter Fallback", local: "Arial" },
  { family: "IBM Plex Mono Fallback", local: "Courier New" },
]

const faceRule = (face: Face) =>
  `@font-face{font-family:"${face.family}";src:url("${face.url}") format("${face.format ?? "woff2"}");font-weight:${face.weight};font-style:normal;font-display:swap}`

const fallbackRule = (fallback: Fallback) =>
  `@font-face{font-family:"${fallback.family}";src:local("${fallback.local}");ascent-override:97%;descent-override:25%;line-gap-override:1%}`

const stylesheet = [...faces.map(faceRule), ...fallbacks.map(fallbackRule)].join("\n")

export function Font() {
  return (
    <>
      <Style>{stylesheet}</Style>
      <Link rel="preload" href={inter} as="font" type="font/woff2" crossorigin="anonymous" />
      <Link rel="preload" href={plexMono} as="font" type="font/woff2" crossorigin="anonymous" />
    </>
  )
}
