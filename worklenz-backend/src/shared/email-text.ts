import { escapeHtmlEntities, htmlToPlainText } from "./utils";

const ZERO_WIDTH_SPACE = "\u200B";

/**
 * Makes a user-controlled value (team, company, person name) safe as plain text in an official email,
 * e.g. in a subject line. Markup is dropped, line breaks and bidi overrides are removed, and URLs, bare
 * domains and addresses are split with zero-width spaces so mail clients do not turn them into links.
 * The visible text stays the same, so names such as "Booking.com" still read normally.
 */
export function toEmailText(value: string | null | undefined): string {
  if (!value) return "";
  return htmlToPlainText(value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, " ")
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/:(?=[/\\])/g, `:${ZERO_WIDTH_SPACE}`)
    .replace(/([.\u3002\uFF0E\uFF61])(?=\S)/g, `$1${ZERO_WIDTH_SPACE}`)
    .trim();
}

/** Encodes a trusted-shape value (address, link) for an HTML body or a quoted attribute. */
export function escapeEmailHtml(value: string): string {
  return escapeHtmlEntities(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Same as toEmailText, encoded for use in an HTML email body or a quoted attribute. */
export function toEmailHtml(value: string | null | undefined): string {
  return escapeEmailHtml(toEmailText(value));
}

/**
 * Fills [PLACEHOLDER] markers in one pass, so a value can neither introduce another placeholder nor be
 * read as a replacement pattern ("$&"). Values must already be encoded for the place they are used in.
 */
export function fillEmailTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\[([A-Z_]+)\]/g, (marker, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : marker
  );
}

export interface IClientInvitationEmailValues {
  clientName?: string | null;
  clientEmail?: string | null;
  companyName?: string | null;
  clientPhone?: string | null;
  teamName?: string | null;
  portalLink: string;
}

/** Fills the client portal invitation template and builds its subject. */
export function buildClientInvitationEmail(template: string, values: IClientInvitationEmailValues) {
  return {
    subject: `Welcome to your Client Portal - ${toEmailText(values.teamName)}`,
    html: fillEmailTemplate(template, {
      VAR_CLIENT_NAME: toEmailHtml(values.clientName) || "Client",
      VAR_CLIENT_EMAIL: escapeEmailHtml(values.clientEmail || ""),
      VAR_COMPANY_NAME: toEmailHtml(values.companyName) || "N/A",
      VAR_CLIENT_PHONE: toEmailHtml(values.clientPhone) || "N/A",
      VAR_TEAM_NAME: toEmailHtml(values.teamName),
      VAR_PORTAL_LINK: escapeEmailHtml(values.portalLink),
    }),
  };
}
