<template>
  <header
    id="js-header"
    class="site-header ui-header"
    :class="{ 'site-header--compact': isHeaderCompact }"
  >
    <div
      class="site-header__section ui-header__section"
      :class="{ 'ui-header__section--compact': isHeaderCompact }"
    >
      <nav
        class="site-header__nav"
        aria-label="Primary"
        @keydown.esc="closeNavMenu($event, 'escape')"
        @focusout="onNavFocusOut"
      >
        <div class="container">
          <div class="site-header__inner">
            <a href="/" ref="logoLinkRef" class="site-header__logo logo-flash-trigger" :aria-label="`${siteName || 'Home'} – home`">
              <!--
                Logo slot. Default rendering: <img> if site/assets/img/logo.png
                exists or `content.header.logoSrc` is set, otherwise text from
                `content.header.logoText` or the site title. Sites that wrap
                Header in a parent component can override entirely via
                <template #logo>.
              -->
              <slot name="logo" :src="logoSrc" :text="logoText" :site-name="siteName">
                <img
                  v-if="logoSrc"
                  :src="logoSrc"
                  :alt="siteName"
                  class="logo-flash-image"
                />
                <span v-else class="site-header__logo-text">{{ logoText || siteName }}</span>
              </slot>
          </a>
          <!--
            The toggle stands before the list it opens, so that Tab goes from
            the button into the links (WCAG 2.4.3). The open list is
            positioned out of the row, so the order does not change the look.
          -->
          <button
            v-if="navItems.length && !hasNavSlot"
            ref="navToggleRef"
            class="site-header__nav-toggle"
            type="button"
            aria-controls="site-header-nav-menu"
            :aria-expanded="isNavOpen ? 'true' : 'false'"
            :aria-label="isNavOpen ? 'Close menu' : 'Open menu'"
            @click="toggleNavMenu"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" width="22" height="22">
              <path
                v-if="isNavOpen"
                d="M6 6l12 12M18 6L6 18"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
              />
              <path
                v-else
                d="M4 7h16M4 12h16M4 17h16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
              />
            </svg>
          </button>
          <!--
            Nav slot. Defaults to a horizontal <ul> of links built from
            `content.header.navItems[]` (each entry: { text, href, target? }).
            No items, no nav.

            Below 720px the row collapses into a disclosure menu behind the
            toggle button below. Before this existed the list was simply
            display:none on narrow viewports, which left phone visitors with
            no primary navigation at all.
          -->
          <slot name="nav" :items="navItems">
            <ul
              v-if="navItems.length"
              id="site-header-nav-menu"
              ref="navMenuRef"
              class="site-header__nav-list"
              :class="{ 'site-header__nav-list--open': isNavOpen }"
            >
              <li v-for="(item, idx) in navItems" :key="`${item.href || item.text}-${idx}`">
                <a
                  :href="item.href"
                  :target="item.target || null"
                  :rel="item.target === '_blank' ? 'noopener noreferrer' : null"
                  @click="closeNavMenu(null, 'selection')"
                >{{ item.text }}</a>
              </li>
            </ul>
          </slot>
          <div v-if="hasHeaderActions || showLocaleLinks || hasActionsSlot" class="site-header__actions">
            <!-- Site-provided extra actions, rendered before the locale dropdown. -->
            <slot name="actions" />
            <component
              v-if="headerActionsComponent"
              :is="headerActionsComponent"
            />
            <div
              v-if="showLocaleLinks && availableLocales.length > 1"
              ref="localeWrapperRef"
              class="locale-wrapper"
              @keydown.esc="closeLocaleMenu($event, 'escape')"
              @focusout="onLocaleWrapperFocusOut"
            >
              <button
                id="languages-dropdown-invoker-2"
                ref="langButtonRef"
                class="locale-toggle"
                type="button"
                aria-controls="languages-dropdown-2"
                :aria-expanded="isLangOpen ? 'true' : 'false'"
                :aria-label="`${currentLocaleCode} – ${languageButtonLabel}`"
                @click="toggleLocaleMenu"
              >
                <span class="locale-flag" aria-hidden="true">
                  {{ localeEmojis[(currentLocale || 'en').toLowerCase()] || '🌐' }}
                </span>
                <span class="locale-label">
                  {{ currentLocaleCode }}
                </span>
                <svg class="locale-toggle__icon" viewBox="0 0 16 16" aria-hidden="true" width="16" height="16">
                  <path
                    d="M4 6l4 4 4-4"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </button>
              <ul
                id="languages-dropdown-2"
                ref="langMenuRef"
                class="locale-menu ui-locale-menu"
                :class="{ 'locale-menu--hidden': !isLangOpen }"
                aria-labelledby="languages-dropdown-invoker-2"
                :style="localeMenuStyle"
              >
                <li v-for="locale in availableLocales" :key="locale">
                  <a
                    class="locale-option"
                    :href="localeHref(locale)"
                    @click="handleLocaleLinkClick(locale)"
                  >
                    <span class="locale-flag" aria-hidden="true">{{ localeEmojis[locale] || '🌐' }}</span>
                    <span class="locale-label">{{ localeLabels[locale] || locale.toUpperCase() }}</span>
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </div>
    </div>
      </nav>
    </div>
  </header>
</template>

<script setup>
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, useSlots, watch } from 'vue';
  import { useRoute } from 'vue-router';
  import { resolveAsset } from '../utils/assetResolver.js';
import { trackEvent } from '../utils/analytics.js';
import { getExtensionComponent } from '../extensions/extensionLoader.js';
import { availableLocales as siteLocales, baseLocale as siteBaseLocale } from '../utils/loadConfig.js';
import { readStoredLocale, writeStoredLocale } from '../utils/webStorage.js';

  const slots = useSlots();
  const hasActionsSlot = computed(() => Boolean(slots.actions));
  // A site overriding the nav slot owns its own responsive behaviour, so the
  // bundled toggle must not render alongside it.
  const hasNavSlot = computed(() => Boolean(slots.nav));

const isLangOpen = ref(false);
const isNavOpen = ref(false);
const isHeaderCompact = ref(false);
const currentLocale = ref('');
const currentLocaleCode = computed(() => (currentLocale.value || 'en').toUpperCase());
const availableLocales = computed(() => siteLocales.map((code) => code.trim()).filter(Boolean));

// Switching language keeps the visitor on the SAME page rather than bouncing
// them to the locale's home. Slugs are shared across locales, so take the
// current path, strip any leading non-base locale segment, and re-prefix with
// the target locale. The base locale is served unprefixed (`/path`); others at
// `/{locale}/path`. (`/{baseLocale}/path` doesn't pre-render and would 404,
// hence the base stays unprefixed.)
const localeHref = (locale) => {
  const segments = (route.path || '/').split('/').filter(Boolean);
  if (segments.length) {
    const first = segments[0].toLowerCase();
    if (first !== siteBaseLocale && availableLocales.value.includes(first)) {
      segments.shift();
    }
  }
  const rest = segments.join('/');
  const slash = injectedSiteData.value?.site?.trailingSlash === true ? '/' : '';
  if (locale === siteBaseLocale) {
    return rest ? `/${rest}${slash}` : '/';
  }
  return rest ? `/${locale}/${rest}${slash}` : `/${locale}${slash}`;
};
const localeLabels = {
  en: 'English',
  fr: 'Français',
  es: 'Español',
  de: 'Deutsch',
  ja: '日本語',
  ko: '한국어',
  pt: 'Português',
  ru: 'Русский',
  tr: 'Türkçe',
  vi: 'Tiếng Việt',
  id: 'Bahasa Indonesia',
  zh: '简体中文',
  th: 'ไทย',
  hi: 'हिन्दी',
  fil: 'Filipino',
};

const localeEmojis = {
  en: '🇺🇸',
  fr: '🇫🇷',
  es: '🇪🇸',
  de: '🇩🇪',
  ja: '🇯🇵',
  ko: '🇰🇷',
  pt: '🇵🇹',
  ru: '🇷🇺',
  tr: '🇹🇷',
  vi: '🇻🇳',
  id: '🇮🇩',
  zh: '🇨🇳',
  th: '🇹🇭',
  hi: '🇮🇳',
  fil: '🇵🇭',
};
  const langButtonRef = ref(null);
  const langMenuRef = ref(null);
  const navToggleRef = ref(null);
  const navMenuRef = ref(null);
  const localeWrapperRef = ref(null);
  const localeMenuStyle = ref({ animationDuration: '500ms' });
  const logoLinkRef = ref(null);
  const route = useRoute();
  const showLocaleLinks = ref(true);

  // Extension slot: render HeaderActions component if an extension registered one
  const headerActionsComponent = computed(() => getExtensionComponent('HeaderActions'));
  const hasHeaderActions = computed(() => Boolean(headerActionsComponent.value));

  let removeLogoListeners = () => {};
  let logoFlashTimeoutId = null;

const handleHeaderScroll = () => {
  if (typeof window === 'undefined') return;
  isHeaderCompact.value = window.scrollY > 30;
};

const updateLocaleMenuPosition = () => {
    if (typeof window === 'undefined') return;
    const menuEl = langMenuRef.value;
    const wrapperEl = localeWrapperRef.value;
    const headerEl = document.getElementById('js-header');
    if (!menuEl || !wrapperEl || !headerEl) return;

    const wrapperRect = wrapperEl.getBoundingClientRect();
    const headerRect = headerEl.getBoundingClientRect();
    const topOffset = Math.max(headerRect.bottom - wrapperRect.top, 0);

    localeMenuStyle.value = {
      animationDuration: '500ms',
      top: `${topOffset}px`,
    };
  };

  const handleViewportChange = () => {
    if (isLangOpen.value) {
      updateLocaleMenuPosition();
    }
    // Above the breakpoint the toggle is display:none. Leaving isNavOpen true
    // would strand aria-expanded="true" on a button no longer in the a11y tree.
    if (isNavOpen.value && typeof window !== 'undefined' && window.innerWidth >= 720) {
      isNavOpen.value = false;
    }
  };

  const onDocumentClick = (e) => {
    const navBtn = navToggleRef.value;
    const navMenu = navMenuRef.value;
    if (isNavOpen.value && !navBtn?.contains(e.target) && !navMenu?.contains(e.target)) {
      isNavOpen.value = false;
      trackEvent('header_nav_menu_toggle', { state: 'close', trigger: 'outside_click' });
    }

    const btn = langButtonRef.value;
    const menu = langMenuRef.value;
    if (btn && btn.contains(e.target)) return; // toggle handled by button
    if (menu && !menu.contains(e.target)) {
      if (isLangOpen.value) {
        isLangOpen.value = false;
        trackEvent('header_locale_menu_toggle', {
          state: 'close',
          trigger: 'outside_click',
          active_locale: currentLocale.value || 'en',
        });
      }
    }
  };

  // Closes the dropdown and (for keyboard dismissal) returns focus to the
  // toggle button. Without focus restoration, ESC would leave focus on a
  // hidden menu item — failing 1.4.13 (Content on Hover or Focus).
  const closeLocaleMenu = (event, trigger = 'escape') => {
    if (!isLangOpen.value) return;
    if (event) {
      event.preventDefault?.();
      event.stopPropagation?.();
    }
    isLangOpen.value = false;
    trackEvent('header_locale_menu_toggle', {
      state: 'close',
      trigger,
      active_locale: currentLocale.value || 'en',
    });
    if (trigger === 'escape') {
      nextTick(() => langButtonRef.value?.focus());
    }
  };

  const toggleNavMenu = () => {
    isNavOpen.value = !isNavOpen.value;
    trackEvent('header_nav_menu_toggle', {
      state: isNavOpen.value ? 'open' : 'close',
      trigger: 'click',
    });
  };

  // Mirrors closeLocaleMenu: ESC restores focus to the toggle so keyboard
  // dismissal doesn't strand focus inside a hidden menu (WCAG 2.4.3, 1.4.13).
  const closeNavMenu = (event, trigger = 'escape') => {
    if (!isNavOpen.value) return;
    if (event) {
      event.preventDefault?.();
      event.stopPropagation?.();
    }
    isNavOpen.value = false;
    trackEvent('header_nav_menu_toggle', { state: 'close', trigger });
    if (trigger === 'escape') {
      nextTick(() => navToggleRef.value?.focus());
    }
  };

  // Closes the menu when focus leaves both the menu and its toggle. Scoped to
  // those two elements rather than the whole <nav> so tabbing from a menu link
  // to the locale button (also inside <nav>) still dismisses it.
  const onNavFocusOut = (event) => {
    if (!isNavOpen.value) return;
    const next = event.relatedTarget;
    if (!next) return;
    if (navMenuRef.value?.contains(next)) return;
    if (navToggleRef.value?.contains(next)) return;
    closeNavMenu(null, 'focusout');
  };

  // Closes the menu when keyboard focus leaves the wrapper entirely.
  // Without this, Tab would walk past the dropdown but leave it visible
  // and clickable — also fails 1.4.13's "dismissable" requirement.
  const onLocaleWrapperFocusOut = (event) => {
    if (!isLangOpen.value) return;
    const wrapper = localeWrapperRef.value;
    const next = event.relatedTarget;
    if (wrapper && next && wrapper.contains(next)) return;
    closeLocaleMenu(null, 'focusout');
  };

  const prefersReducedMotion = () =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const triggerLogoFlash = () => {
    if (prefersReducedMotion()) return;
    const el = logoLinkRef.value;
    if (!el || el.classList.contains('logo-flash-active')) return;

    el.classList.add('logo-flash-active');
    if (logoFlashTimeoutId) {
      window.clearTimeout(logoFlashTimeoutId);
    }
    logoFlashTimeoutId = window.setTimeout(() => {
      el.classList.remove('logo-flash-active');
      logoFlashTimeoutId = null;
    }, 460);
  };

  const setupLogoFlash = () => {
    if (prefersReducedMotion()) return;
    const el = logoLinkRef.value;
    if (!el) return;

    const handlePointerEnter = () => triggerLogoFlash();
    const handleFocus = () => triggerLogoFlash();

    el.addEventListener('pointerenter', handlePointerEnter);
    el.addEventListener('focus', handleFocus);

    removeLogoListeners = () => {
      el.removeEventListener('pointerenter', handlePointerEnter);
      el.removeEventListener('focus', handleFocus);
    };

    requestAnimationFrame(() => {
      window.setTimeout(() => triggerLogoFlash(), 260);
    });
  };

  const injectedSiteData = inject('siteData', ref({}));
  const pageContent = inject('pageContent', ref({}));

  const siteName = computed(() => injectedSiteData.value?.site?.title || '');

  // Header content (merged from shared.json + per-page overrides). Four
  // optional knobs sites can use to customise the bundled Header without
  // wrapping it in a parent component:
  //   - content.header.logoText  → text shown in place of the site title
  //   - content.header.logoSrc   → full URL to use as the logo image
  //                                 (overrides the site/assets/img/logo.png
  //                                 asset resolution)
  //   - content.header.navItems  → array of { text, href, target? } to
  //                                 render as a top-level nav menu
  //   - content.header.languageButtonLabel
  //                              → what the language button does, for screen
  //                                 readers, in the page's language. The code
  //                                 on the button always comes first, so the
  //                                 name holds the visible text (WCAG 2.5.3)
  const headerContent = computed(() => {
    const fromPage = pageContent.value?.header;
    if (fromPage && typeof fromPage === 'object') return fromPage;
    const fromSite = injectedSiteData.value?.header;
    return (fromSite && typeof fromSite === 'object') ? fromSite : {};
  });
  const logoText = computed(() => {
    const t = headerContent.value?.logoText;
    return typeof t === 'string' && t.trim() ? t.trim() : '';
  });
  const logoSrc = computed(() => {
    const customSrc = headerContent.value?.logoSrc;
    if (typeof customSrc === 'string' && customSrc.trim()) {
      return customSrc.trim();
    }
    // Fall back to the conventional site/assets/img/logo.png. resolveAsset
    // returns '' when the asset doesn't exist; we treat that as "no image"
    // and the template renders the text fallback instead of a broken <img>.
    return resolveAsset('img/logo.png') || '';
  });
  const languageButtonLabel = computed(() => {
    const label = headerContent.value?.languageButtonLabel;
    return typeof label === 'string' && label.trim() ? label.trim() : 'Change language';
  });
  const navItems = computed(() => {
    const items = headerContent.value?.navItems;
    return Array.isArray(items) ? items.filter((it) => it && typeof it === 'object') : [];
  });

  const resolveHeaderSettings = () => {
    const pageHeader = pageContent.value?.header;
    if (pageHeader && typeof pageHeader === 'object') {
      return pageHeader;
    }
    const globalHeader = injectedSiteData.value?.header;
    if (globalHeader && typeof globalHeader === 'object') {
      return globalHeader;
    }
    return {};
  };

  const applyHeaderSettings = () => {
    const headerSettings = resolveHeaderSettings();
    showLocaleLinks.value = typeof headerSettings.showLocaleLinks === 'boolean'
      ? headerSettings.showLocaleLinks
      : true;
  };

  watch(
    () => [
      pageContent.value?.header,
      injectedSiteData.value?.header,
    ],
    () => {
      applyHeaderSettings();
      handleViewportChange();
    },
    { immediate: true }
  );

  watch(
    () => isLangOpen.value,
    (open) => {
      if (open) {
        nextTick(() => {
          updateLocaleMenuPosition();
        });
      }
    }
  );

  const toggleLocaleMenu = () => {
    if (!isLangOpen.value) {
      updateLocaleMenuPosition();
    }
    const nextState = !isLangOpen.value;
    isLangOpen.value = nextState;
    trackEvent('header_locale_menu_toggle', {
      state: nextState ? 'open' : 'close',
      trigger: 'button',
      active_locale: currentLocale.value || 'en',
    });
    if (nextState) {
      nextTick(() => {
        updateLocaleMenuPosition();
      });
    }
  };

  const handleLocaleLinkClick = (locale) => {
    trackEvent('header_locale_selected', {
      selected_locale: locale,
      previous_locale: currentLocale.value || 'en',
      source: 'dropdown',
    });
    if (isLangOpen.value) {
      trackEvent('header_locale_menu_toggle', {
        state: 'close',
        trigger: 'selection',
        active_locale: currentLocale.value || 'en',
      });
    }
    isLangOpen.value = false;
    // Persist the user's explicit choice so it survives navigation to the
    // unprefixed base-locale URL (`/`). The router guard only writes
    // localStorage when a locale param is present in the URL — clicking
    // the base locale navigates to `/` (no param), so the write must
    // happen here instead. Also keeps loadConfigData's localStorage
    // fallback in sync with the active selection.
    if (!import.meta.env.SSR) {
      writeStoredLocale(locale);
    }
  };

  onMounted(() => {
    handleHeaderScroll();
    const loc = (route.params.locale || readStoredLocale() || 'en').toString();
    currentLocale.value = loc;
    document.addEventListener('click', onDocumentClick);
    setupLogoFlash();
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', handleViewportChange, { passive: true });
      window.addEventListener('scroll', handleViewportChange, { passive: true });
      window.addEventListener('scroll', handleHeaderScroll, { passive: true });
    }
    updateLocaleMenuPosition();
  });

  onBeforeUnmount(() => {
    document.removeEventListener('click', onDocumentClick);
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange);
      window.removeEventListener('scroll', handleHeaderScroll);
    }
    removeLogoListeners();
    if (logoFlashTimeoutId) {
      window.clearTimeout(logoFlashTimeoutId);
      logoFlashTimeoutId = null;
    }
  });

  watch(
    () => route.params.locale,
    (nextLocale) => {
      const normalized = typeof nextLocale === 'string' && nextLocale.trim() ? nextLocale.trim() : 'en';
      currentLocale.value = normalized;
    }
  );

  // In-SPA navigation must dismiss the mobile menu. The link click handler
  // covers taps on the menu's own links; this covers everything else that
  // changes the route while it's open (back button, a link elsewhere on the
  // page, a programmatic push).
  watch(
    () => route.path,
    () => {
      isNavOpen.value = false;
    }
  );
</script>

<style scoped>
.site-header {
  position: sticky;
  top: 0;
  z-index: 50;
  background: color-mix(in srgb, var(--brand-header-bg, #020409) 92%, transparent);
  color: var(--brand-header-text, var(--brand-fg-100, #f0eaf3));
  box-shadow: var(--site-header-shadow, 0 18px 45px rgba(0, 0, 0, 0.35));
  transition: transform 0.3s ease, background 0.3s ease, box-shadow 0.3s ease;
}

.site-header--compact {
  background: color-mix(in srgb, var(--brand-header-bg, #020409) 98%, transparent);
  box-shadow: var(--site-header-shadow-compact, 0 10px 30px rgba(1, 1, 12, 0.6));
}

.site-header__section {
  padding-block: clamp(10px, 2vw, 16px);
}

.site-header--compact .site-header__section {
  padding-block: clamp(6px, 1.5vw, 12px);
  transition: padding 0.2s ease;
}

.site-header__logo img {
  transition: transform 0.2s ease;
}

.site-header--compact .site-header__logo img {
  transform: scale(0.92);
}

.site-header__inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: clamp(8px, 2vw, 24px);
  width: 100%;
}

.site-header__logo {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.site-header__logo img {
  max-height: 44px;
  width: auto;
}

/* Text fallback when no logo asset / logoSrc is provided. Uses theme tokens
   so the active theme drives appearance; consumers can override via scoped
   CSS in a wrapping component or a brand-var override. */
.site-header__logo-text {
  font-family: var(--ui-font-display, var(--ui-font-body, inherit));
  font-weight: 600;
  font-size: clamp(1rem, 2.5vw, 1.25rem);
  letter-spacing: 0.02em;
  color: var(--brand-header-text, var(--brand-fg-100, inherit));
  white-space: nowrap;
}

/* Nav menu rendered from content.header.navItems[]. Sits between the logo
   and the actions cluster.

   Below 720px it becomes a disclosure panel dropped beneath the header bar,
   opened by .site-header__nav-toggle. (It used to be plain display:none here,
   with no toggle — phone visitors got no primary navigation at all.) Sites
   that want something else still override the nav slot, which also suppresses
   the bundled toggle. */
.site-header__nav-list {
  display: none;
  list-style: none;
  margin: 0;
  padding: 0;
  gap: clamp(0.75rem, 2vw, 1.75rem);
  align-items: center;
}
.site-header__nav-list--open {
  /* Containing block is .site-header (position: sticky), so this drops the
     panel flush under the full-width bar rather than under the inner column. */
  display: flex;
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  flex-direction: column;
  align-items: stretch;
  gap: 0;
  padding: 0.5rem 0;
  background: var(--brand-header-bg, #020409);
  border-top: 1px solid var(--ui-header-divider, rgba(255, 255, 255, 0.12));
  box-shadow: var(--site-header-shadow, 0 18px 45px rgba(0, 0, 0, 0.35));
  max-height: calc(100dvh - 100%);
  overflow-y: auto;
}
.site-header__nav-list--open a {
  display: block;
  /* Comfortably past the 24x24 minimum for pointer targets (WCAG 2.5.8). */
  padding: 0.85rem clamp(1rem, 5vw, 2rem);
}

/* Toggle is mobile-only; the row speaks for itself at 720px and up. */
.site-header__nav-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  /* 44px square — the comfortable touch target, well past WCAG 2.5.8's 24px. */
  width: 44px;
  height: 44px;
  margin-left: auto;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.site-header__nav-toggle:hover {
  background: var(--ui-header-hover, rgba(255, 255, 255, 0.08));
}

@media (min-width: 720px) {
  .site-header__nav-list {
    display: flex;
  }
  /* Neutralize the open state above the breakpoint: resizing past it while the
     menu is open must not leave a dropped panel on a desktop layout. */
  .site-header__nav-list--open {
    position: static;
    flex-direction: row;
    align-items: center;
    gap: clamp(0.75rem, 2vw, 1.75rem);
    padding: 0;
    background: none;
    border-top: 0;
    box-shadow: none;
    max-height: none;
    overflow-y: visible;
  }
  .site-header__nav-list--open a {
    display: inline;
    padding: 0;
  }
  .site-header__nav-toggle {
    display: none;
  }
}
.site-header__nav-list a {
  color: var(--brand-header-text, var(--brand-fg-100, inherit));
  text-decoration: none;
  font-weight: 500;
  font-size: 0.95rem;
  transition: opacity 0.15s ease;
}
.site-header__nav-list a:hover,
.site-header__nav-list a:focus-visible {
  opacity: 0.7;
  text-decoration: underline;
}

.site-header__actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  flex: 1 1 auto;
  min-width: 0;
  gap: clamp(8px, 2vw, 20px);
}

.locale-wrapper {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
}

.locale-wrapper .locale-toggle {
  line-height: 1;
}

.ui-header .locale-toggle,
.ui-header .locale-toggle:visited {
  display: inline-flex;
  align-items: center;
  color: var(--ui-header-chip-color, var(--brand-header-text, #ffffff));
  gap: 0.35rem;
  text-decoration: none;
  padding: 0.4rem 0.85rem;
  border-radius: 999px;
  border: 1px solid var(--ui-header-chip-border, rgba(255, 255, 255, 0.25));
  background: var(--ui-header-chip-bg, rgba(0, 0, 0, 0.65));
  font-weight: 600;
  letter-spacing: 0.12em;
  opacity: 0.85;
  text-transform: uppercase;
  transition: opacity 0.2s ease;
}

.ui-header .locale-toggle:hover,
.ui-header .locale-toggle:focus-visible {
  opacity: 1;
  text-decoration: none;
  color: var(--ui-header-chip-color, var(--brand-header-text, #ffffff));
  border-color: color-mix(in srgb, var(--ui-header-chip-border, rgba(255, 255, 255, 0.25)) 140%, transparent);
}

.locale-toggle__icon {
  margin-left: 0.25rem;
}

.ui-locale-menu {
  position: absolute;
  right: 0;
  top: 0;
  background: var(--ui-locale-menu-bg, var(--brand-surface-card-bg, #1a1624));
  color: var(--ui-locale-menu-color, #ffffff);
  border: 1px solid color-mix(in srgb, var(--brand-accent-electric, #4f6cf0) 25%, transparent);
  border-radius: 16px;
  padding: 10px 0 15px;
  box-shadow: var(--brand-surface-card-shadow, 0 12px 32px rgba(0, 0, 0, 0.45));
  z-index: 2;
  background-clip: padding-box;
}

.locale-menu {
  max-height: min(70vh, 24rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 0.25rem;
  scrollbar-gutter: stable both-edges;
  top: 0;
  right: 0;
  left: auto;
  z-index: 400;
}

.locale-menu::-webkit-scrollbar {
  width: 6px;
}

.locale-menu::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.24);
  border-radius: 999px;
}

.locale-menu::-webkit-scrollbar-track {
  background: transparent;
}

.locale-menu--hidden {
  opacity: 0;
  pointer-events: none;
  transform: translateY(-6px);
}

.locale-wrapper .ui-locale-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 12px);
  list-style: none;
  margin: 0;
  min-width: 200px;
  max-width: 280px;
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.locale-option,
.locale-option:visited {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  font-size: 0.78rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
  padding: 5px 20px;
  color: var(--ui-locale-menu-color, #ffffff);
  text-decoration: none;
  opacity: 0.85;
  transition: opacity 0.2s ease, color 0.2s ease, background 0.2s ease;
}

.locale-option .locale-label {
  overflow: hidden;
  text-overflow: ellipsis;
  display: inline-flex;
  align-items: center;
  line-height: 1;
}

.locale-option:hover,
.locale-option:focus-visible {
  opacity: 1;
  color: var(--ui-locale-menu-hover-color, #ffffff);
  background: var(--ui-locale-menu-hover-bg);
  text-decoration: none;
}

.locale-flag {
  font-size: 1rem;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
}

.locale-toggle .locale-label,
.locale-toggle .locale-flag {
  display: inline-flex;
  align-items: center;
  line-height: 1;
  gap: 0.5rem;
}

@media (max-width: 767px) {
  .site-header__inner {
    gap: clamp(6px, 3vw, 16px);
  }
}

@media (max-width: 520px) {
  .site-header__inner {
    gap: clamp(4px, 2vw, 12px);
  }

  .site-header__actions {
    gap: clamp(4px, 2vw, 10px);
  }

  .locale-toggle {
    padding: 0.32rem 0.7rem;
    font-size: 0.7rem;
    letter-spacing: 0.08em;
  }
}

@media (max-width: 576px) {
  .locale-menu {
    min-width: clamp(12rem, 70vw, 16rem);
    max-width: clamp(12rem, 80vw, 18rem);
    right: -4px;
    left: auto;
  }
}
</style>
