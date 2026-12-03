/**
 * Site-wide settings used when the apps are assembled into one website (`pnpm build` → dist/).
 *
 * - apps/home is served at the site root.
 * - Every tool is served at `${siteUrl}/<slug>/`, where the slug comes from the `framelumo.slug`
 *   field of the tool's package.json.
 */
export default {
  /**
   * Public URL of the site root, no trailing slash. Used for canonical links, og:url and the sitemap.
   * Override at build time with the SITE_URL env var.
   */
  siteUrl: (process.env.SITE_URL || 'https://framelumo.com').replace(/\/+$/, ''),

  /**
   * Custom domain for GitHub Pages. A CNAME file is written to dist/ when set.
   * Override at build time with the CUSTOM_DOMAIN env var; set to null to serve from
   * <user>.github.io/<repo>/ instead.
   */
  customDomain: process.env.CUSTOM_DOMAIN || 'framelumo.com',

  name: 'Framelumo',
  /** Source repository, linked from the home page. Set to null to hide the link. */
  repoUrl: 'https://github.com/MaurerKrisztian/framelumo',
  tagline: 'Free video, audio, image and PDF tools that run in your browser. Edit, compress, add subtitles, merge PDFs and more, without uploading your files.',
};
