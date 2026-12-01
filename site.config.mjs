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
   * With a custom domain, change this to e.g. 'https://www.yourdomain.com'.
   */
  siteUrl: (process.env.SITE_URL || 'https://maurerkrisztian.github.io/framelumo').replace(/\/+$/, ''),

  /**
   * Custom domain for GitHub Pages (e.g. 'www.yourdomain.com'). When set, a CNAME file is written to
   * dist/. Leave null to serve from <user>.github.io/<repo>/.
   */
  customDomain: process.env.CUSTOM_DOMAIN || null,

  name: 'Framelumo',
  /** Source repository, linked from the home page. Set to null to hide the link. */
  repoUrl: 'https://github.com/MaurerKrisztian/framelumo',
  tagline: 'Free video, audio and image tools that run in your browser. Edit, compress, add subtitles and more, without uploading your files.',
};
