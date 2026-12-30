// The browser's first render replaces the prerendered page (vite-ssg mounts
// with createApp, which empties #app), so it has to be complete at once. A
// component still downloading leaves a hole where its text was, and everything
// below it jumps up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';

vi.mock('vite-ssg', () => ({ ViteSSG: (App, options, setup) => ({ App, options, setup }) }));

import { createCmsApp } from '../src/main.js';
import { registerExtension } from '../src/extensions/extensionLoader.js';
import { setConfigLoader } from '../src/utils/loadConfig.js';
import { setSiteComponents } from '../src/utils/componentRegistry.js';

const PRERENDERED = '<main><article class="late-text">Our terms</article></main><footer>Bye</footer>';
const LateText = { props: ['content', 'configKey'], render: () => h('article', { class: 'late-text' }, 'Our terms') };
const loadLateText = vi.fn();
const loadOther = vi.fn();
let downloads;
let mounted;

await registerExtension({
  manifest: {
    slug: 'late', version: '1.0.0', license: 'MIT', provider: { name: 'Late' },
    components: [
      { name: 'LateText', module: './LateText.vue', configKey: 'late' },
      { name: 'OtherPageOnly', module: './OtherPageOnly.vue', configKey: 'other' },
    ],
  },
  components: { './LateText.vue': () => loadLateText(), './OtherPageOnly.vue': () => loadOther() },
});

function siteConfig(components) {
  return {
    site: { title: 'Acme' },
    shared: { content: {} },
    pages: {
      home: { path: '/', components: ['OtherPageOnly'], content: {} },
      terms: { path: '/terms', components, content: {} },
    },
  };
}

// The steps of vite-ssg's own client start, up to and including the mount.
async function start(components, url = '/terms/') {
  window.happyDOM.setURL(`https://acme.test${url}`);
  document.body.innerHTML = `<div id="app">${PRERENDERED}</div>`;
  const { App, options, setup } = createCmsApp();
  const app = createApp(App);
  app.config.errorHandler = () => {}; // Vue's development build rethrows otherwise
  const router = createRouter({ routes: options.routes, history: createMemoryHistory() });
  await setup({ app, router, isClient: true, initialState: { siteConfig: siteConfig(components), siteConfigLocale: 'default' } });
  app.use(router);
  await router.push(url);
  app.mount('#app');
  mounted = app;
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
const page = () => document.querySelector('#app');

beforeEach(() => {
  downloads = Promise.withResolvers();
  setConfigLoader({ loadConfigData: async () => siteConfig(['LateText']), availableLocales: ['en'], baseLocale: 'en' });
  loadOther.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  mounted?.unmount();
  mounted = null;
  setSiteComponents({});
  vi.restoreAllMocks();
});

// Each case uses the download once: Vue keeps a component it has loaded.
describe('first render of a page with extension components', () => {
  it('still mounts when the component cannot be loaded', async () => {
    loadLateText.mockRejectedValueOnce(new Error('gone'));
    await start(['LateText']);
    expect(page().querySelector('main')).not.toBeNull();
    expect(page().querySelector('.late-text')).toBeNull();
  });

  it('does not wait for a component the page does not show', async () => {
    setSiteComponents({ './LateText.vue': { default: { render: () => h('p', 'Site version') } } });
    loadLateText.mockReset().mockReturnValue(downloads.promise);
    await start(['LateText', { name: 'LateText', source: 'late', enabled: false }]);
    expect(page().textContent).toContain('Site version');
    expect(loadLateText).not.toHaveBeenCalled();
    expect(loadOther).not.toHaveBeenCalled();
  });

  it('keeps the prerendered page until the component is here, then shows it at once', async () => {
    loadLateText.mockReset().mockReturnValue(downloads.promise);
    const started = start([{ name: 'LateText', source: 'late' }]);
    await settle();
    expect(page().innerHTML).toBe(PRERENDERED);

    let missing = false;
    const observer = new MutationObserver(() => { missing ||= !page().querySelector('.late-text'); });
    observer.observe(page(), { childList: true, subtree: true });
    downloads.resolve({ default: LateText });
    await started;
    // Checked straight after the mount, before anything else can run.
    expect(page().querySelector('main .late-text')?.textContent).toBe('Our terms');
    await settle();
    observer.disconnect();
    expect(missing).toBe(false);
    expect(loadOther).not.toHaveBeenCalled();
  });

  it.each([['LateText'], ['late:LateText']])('recognises the entry %s', async (entry) => {
    await start([entry]);
    expect(page().querySelector('main .late-text')).not.toBeNull();
  });

  it('loads the home page\'s components for the home address', async () => {
    loadOther.mockResolvedValue({ default: LateText });
    await start(['LateText'], '/');
    expect(loadOther).toHaveBeenCalledOnce();
    expect(page().querySelector('main .late-text')).not.toBeNull();
  });
});
