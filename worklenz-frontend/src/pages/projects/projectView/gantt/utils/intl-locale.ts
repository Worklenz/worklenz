/**
 * Converts an app language code (e.g. "zh_cn", "pt_BR") into a BCP 47 tag that Intl accepts
 * ("zh-CN", "pt-BR"). Intl throws RangeError on underscores, so the raw i18n language must
 * never be passed straight through. Returns undefined (runtime default locale) if the code
 * is empty or still not a valid tag.
 */
export const toIntlLocale = (language?: string | null): string | undefined => {
  if (!language) return undefined;
  const parts = language.trim().replace(/_/g, '-').split('-').filter(Boolean);
  if (parts.length === 0) return undefined;
  const [lang, ...rest] = parts;
  const normalized = [
    lang.toLowerCase(),
    ...rest.map(part =>
      part.length === 2 ? part.toUpperCase() : part.length === 4 ? part[0].toUpperCase() + part.slice(1).toLowerCase() : part
    ),
  ].join('-');
  try {
    return Intl.getCanonicalLocales(normalized)[0];
  } catch {
    return undefined;
  }
};
