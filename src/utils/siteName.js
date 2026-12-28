/**
 * The site's own name, for the places that ask "what is this site called"
 * rather than "what is this page's title": og:site_name, the `WebSite` and
 * `Organization` data, the web app manifest. `site.title` often carries a
 * tagline ("Acme | Fine tools since 1950"); `site.name` is the name alone.
 */
export function siteName(site) {
  for (const value of [site?.name, site?.title]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}
