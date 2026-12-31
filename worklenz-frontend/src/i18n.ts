import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import HttpApi from 'i18next-http-backend';
import { addonLocales } from 'virtual:addons-registry';

i18n
  .use(HttpApi)
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    fallbackLng: 'en',
    defaultNS: 'common',
    ns: ['common', 'home', 'task-drawer/task-drawer', 'all-project-list', 'project-view-docs'], // Preload namespaces used on first paint

    interpolation: {
      escapeValue: false,
    },

    detection: {
      order: ['localStorage', 'navigator'],
      caches: ['localStorage'],
    },

    debug: false,

    backend: {
      // Bump when locale JSON changes so browsers do not keep a stale translation file.
      loadPath: '/locales/{{lng}}/{{ns}}.json?v=20261231-api-keys-and-task-activity',
    },

    // Add-on bundles are registered in memory below, alongside the HTTP-loaded namespaces.
    partialBundledLanguages: true,

    react: {
      useSuspense: false,
    },
  });

// Register add-on translations under the add-on id as namespace. Languages an add-on does
// not ship fall back to English through `fallbackLng`.
for (const [namespace, bundles] of Object.entries(addonLocales ?? {})) {
  for (const [language, resources] of Object.entries(bundles)) {
    i18n.addResourceBundle(language, namespace, resources, true, true);
  }
}

export default i18n;
