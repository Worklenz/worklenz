import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import HttpApi from 'i18next-http-backend';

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
      loadPath: '/locales/{{lng}}/{{ns}}.json?v=20261204-integration-center-mcp-status',
    },

    react: {
      useSuspense: false,
    },
  });

export default i18n;
