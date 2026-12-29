import i18next from "../config/i18n";
import { htmlToPlainText } from "./utils";

export const LINK_IN_NAME_MESSAGE = "Names can't contain web links. Please remove the link and try again.";

/** Runs on unauthenticated input, so it must stay linear: no unbounded repetition. */
const LINK_PATTERN = /[a-z0-9]:\s{0,5}[/\\]{2}|(?:^|[^\p{L}\p{N}])www\.\S/iu;

/**
 * True for explicit links ("https://…", "www.…"). Bare domains are allowed because they are common in
 * real business names ("Booking.com"); emails neutralise those when they are rendered.
 */
export const containsLink = (value: unknown): boolean =>
  // Also test the text left once markup is stripped, because that is what gets stored ("h<b>ttps</b>://…").
  typeof value === "string" && (LINK_PATTERN.test(value) || LINK_PATTERN.test(htmlToPlainText(value)));

export const getLinkInNameMessage = (language?: string): string => {
  const preferred = language?.split(",")[0]?.split(";")[0]?.trim().toLowerCase().split(/[-_]/)[0];
  return i18next.t("notifications:security.linkInName", {
    lng: preferred === "sq" ? "alb" : preferred || "en",
    defaultValue: LINK_IN_NAME_MESSAGE,
  }) || LINK_IN_NAME_MESSAGE;
};
