const site = {
  url: "https://docs.ellmgate.ai",
  homeUrl: "https://ellmgate.ai",
  base: "",
  email: "support@vindcom.com.au",
  github: "https://github.com/VINDCOM-HQ/ellmgate",
  linkedin: "https://www.linkedin.com/company/vindcom",
  discord: "https://discord.gg/9K7QvUmAuP",
  companyUrl: "https://vindcom.com",
  securityPolicyUrl: "https://vindcom.com/security",
  pricingUrl: "https://ellmgate.ai/pricing/",
  privacyUrl: "https://ellmgate.ai/privacy/",
  termsUrl: "https://ellmgate.ai/terms/",
  shareImage: {
    path: "/social-share.png",
    type: "image/png",
    width: 1200,
    height: 630,
    alt: "The Ellmgate logo, a stylised E of three cyan and white bars, on a black background",
    version: "86e3afed2389",
  },
}

export default site

export function shareImageUrl() {
  return `${site.url}${site.base}${site.shareImage.path}?v=${site.shareImage.version}`
}
