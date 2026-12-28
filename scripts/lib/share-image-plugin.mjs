// Vite plugin: write a share picture's width and height beside the setting
// that names it, so the page can emit og:image:width / og:image:height.
//
// The size is read from the file at build and travels in the page's own JSON
// (`meta.imageWidth` / `meta.imageHeight`, or `imageWidth` / `imageHeight` in
// site.json), so a visitor downloads the sizes of no other page. A size the
// author wrote is kept: that is the way to give one for a picture on another
// host, which is never fetched.

import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const STATIC_OG_IMAGE = '/og-image.jpg';

const trimmed = (value) => (typeof value === 'string' ? value.trim() : '');

/** Width and height as shown: an EXIF quarter turn swaps them. Null if unreadable. */
export async function readImageSize(file) {
  try {
    const { width, height, orientation } = await sharp(file).metadata();
    if (!width || !height) return null;
    return orientation >= 5 ? { width: height, height: width } : { width, height };
  } catch {
    return null;
  }
}

/**
 * The file behind an image address of this site, or null: a file in public/,
 * or the source cms-generate-public-assets publishes at that address.
 */
export function findShareImage(image, { siteDir, siteUrl = '' }) {
  let rel = trimmed(image);
  const host = trimmed(siteUrl).replace(/\/+$/, '');
  if (host && rel.startsWith(`${host}/`)) rel = rel.slice(host.length);
  if (!rel || /^([a-z][a-z\d+.-]*:|\/\/)/i.test(rel)) return null;
  rel = rel.split(/[?#]/)[0].replace(/^\/+/, '');
  try { rel = decodeURIComponent(rel); } catch { /* use it as written */ }
  const roots = [path.join(path.dirname(siteDir), 'public'), ...(rel === 'og-image.jpg' ? [siteDir] : [])];
  if (/^img\/share\//.test(rel)) roots.push(path.join(siteDir, 'assets'));
  for (const root of roots) {
    const file = path.join(root, rel);
    if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  return null;
}

// Content files are flat ("meta.image") or nested ({ meta: { image } }).
function pageMeta(json) {
  const nested = json.meta && typeof json.meta === 'object' ? json.meta : null;
  return {
    get: (key) => json[`meta.${key}`] ?? nested?.[key],
    set: (key, value) => {
      if (nested) nested[key] = value;
      else json[`meta.${key}`] = value;
    },
  };
}

function siteFields(json) {
  return { get: (key) => json[key], set: (key, value) => { json[key] = value; } };
}

export function shareImagePlugin({ siteDir: siteDirOption = './site' } = {}) {
  const siteDir = path.resolve(process.cwd(), siteDirOption);
  const contentDirs = [path.join(siteDir, 'content')];
  try { contentDirs.push(fs.realpathSync(contentDirs[0])); } catch { /* no content yet */ }
  const sizes = new Map();
  const warned = new Set();

  const readJson = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return {}; }
  };
  const baseLocale = () => readJson(path.join(contentDirs[0], 'content.config.json')).baseLocale || 'en';

  const sizeOf = (file) => {
    const key = `${file}:${fs.statSync(file).mtimeMs}`;
    if (!sizes.has(key)) sizes.set(key, readImageSize(file));
    return sizes.get(key);
  };

  return {
    name: '@koehler8/cms:share-images',
    enforce: 'pre',
    async transform(code, id) {
      const file = path.normalize((id || '').split('?')[0]);
      if (!file.endsWith('.json')) return null;
      const contentDir = contentDirs.find((dir) => file.startsWith(dir + path.sep));
      if (!contentDir) return null;
      const [locale, kind, ...rest] = path.relative(contentDir, file).split(path.sep);
      const isSite = kind === 'site.json' && rest.length === 0;
      if (!isSite && !(kind === 'pages' && rest.length)) return null;

      let json;
      try { json = JSON.parse(code); } catch { return null; }
      if (!json || typeof json !== 'object' || Array.isArray(json)) return null;

      const fields = isSite ? siteFields(json) : pageMeta(json);
      // Same order as buildSocialMeta. A translation that names no picture
      // inherits the base locale's, size included.
      const image = trimmed(isSite ? fields.get('image') || fields.get('ogImage') : fields.get('image'))
        || (isSite && locale === baseLocale() ? STATIC_OG_IMAGE : '');
      if (!image || (fields.get('imageWidth') && fields.get('imageHeight'))) return null;

      const siteUrl = isSite && json.url
        ? json.url
        : readJson(path.join(contentDir, baseLocale(), 'site.json')).url;
      const source = findShareImage(image, { siteDir, siteUrl });
      if (!source) {
        // A missing share picture is invisible on the page itself.
        const own = !/^([a-z][a-z\d+.-]*:|\/\/)/i.test(image);
        if (own && image !== STATIC_OG_IMAGE && !warned.has(file)) {
          warned.add(file);
          this.warn(`${path.relative(contentDir, file)}: the share picture "${image}" is not in public/.`
            + ' Put it in site/assets/img/share/ and name it as "img/share/<file>".');
        }
        return null;
      }
      const size = await sizeOf(source);
      if (!size) return null;
      fields.set('imageWidth', size.width);
      fields.set('imageHeight', size.height);
      return { code: JSON.stringify(json), map: null };
    },
  };
}
