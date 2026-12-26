import i18next from "../config/i18n";

export const LINK_IN_NAME_MESSAGE = "Names can't contain web links. Please remove the link and try again.";

/**
 * True for explicit links ("https://…", "www.…"). Bare domains are allowed because they are common in
 * real business names ("Booking.com"); emails neutralise those when they are rendered.
 * Runs on unauthenticated input, so the pattern must stay linear: no unbounded repetition.
 */
export const containsLink = (value: unknown): boolean =>
  typeof value === "string" && /[a-z0-9]:\s{0,5}[/\\]{2}|(?:^|[^\p{L}\p{N}])www\.\S/iu.test(value);

export const getLinkInNameMessage = (language?: string): string => {
  const preferred = language?.split(",")[0]?.split(";")[0]?.trim().toLowerCase().split(/[-_]/)[0];
  return i18next.t("notifications:security.linkInName", {
    lng: preferred === "sq" ? "alb" : preferred || "en",
    defaultValue: LINK_IN_NAME_MESSAGE,
  }) || LINK_IN_NAME_MESSAGE;
};
