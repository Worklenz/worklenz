import type { ClientRole } from '@/types/client-portal/v2/access';
import type {
  ClientNotificationEvent,
  MessageTemplateKey,
  MessageTemplates,
} from '@/types/client-portal/v2/settings';
import type { LastNudge, ShareLinkTargetType } from '@/types/client-portal/v2/share';

export const SHARE_NS = 'client-portal-v2-share';

export type TemplateChoice = MessageTemplateKey | 'blank';

export type TemplatePlaceholder = 'first_name' | 'item' | 'link' | 'workspace' | 'your_name';

export interface AccessFlagsValue {
  role: ClientRole;
  can_approve: boolean;
  sees_billing: boolean;
}

export const DEFAULT_NEW_PERSON_ACCESS: AccessFlagsValue = {
  role: 'member',
  can_approve: false,
  sees_billing: false,
};

/** Default invite, approval, and general templates across all 9 app locales. */
export const DEFAULT_MESSAGE_TEMPLATES: Record<string, Record<MessageTemplateKey, string>> = {
  en: {
    invite: 'Hi {first_name}, here is your link to the {workspace} client portal: {link}',
    approval: 'Hi {first_name}, {item} is ready for your approval. Review it here: {link}',
    general: 'Hi {first_name}, you have an update in the {workspace} client portal: {link}',
  },
  de: {
    invite: 'Hallo {first_name}, hier ist Ihr Link zum Kundenportal von {workspace}: {link}',
    approval: 'Hallo {first_name}, {item} ist bereit zur Freigabe. Hier prüfen: {link}',
    general: 'Hallo {first_name}, es gibt ein Update im Kundenportal von {workspace}: {link}',
  },
  es: {
    invite: 'Hola {first_name}, aquí tienes tu enlace al portal de clientes de {workspace}: {link}',
    approval: 'Hola {first_name}, {item} está listo para tu aprobación. Revísalo aquí: {link}',
    general: 'Hola {first_name}, tienes una actualización en el portal de clientes de {workspace}: {link}',
  },
  fr: {
    invite: 'Bonjour {first_name}, voici votre lien vers le portail client {workspace} : {link}',
    approval: 'Bonjour {first_name}, {item} est prêt pour votre approbation. Consultez-le ici : {link}',
    general: 'Bonjour {first_name}, vous avez une mise à jour dans le portail client {workspace} : {link}',
  },
  it: {
    invite: 'Ciao {first_name}, ecco il tuo link al portale clienti di {workspace}: {link}',
    approval: 'Ciao {first_name}, {item} è pronto per la tua approvazione. Controllalo qui: {link}',
    general: 'Ciao {first_name}, hai un aggiornamento nel portale clienti di {workspace}: {link}',
  },
  pl: {
    invite: 'Cześć {first_name}, oto Twój link do portalu klienta {workspace}: {link}',
    approval: 'Cześć {first_name}, element {item} czeka na Twoje zatwierdzenie. Sprawdź go tutaj: {link}',
    general: 'Cześć {first_name}, masz aktualizację w portalu klienta {workspace}: {link}',
  },
  pt: {
    invite: 'Olá {first_name}, aqui está o seu link para o portal do cliente {workspace}: {link}',
    approval: 'Olá {first_name}, {item} está pronto para sua aprovação. Revise aqui: {link}',
    general: 'Olá {first_name}, você tem uma atualização no portal do cliente {workspace}: {link}',
  },
  zh: {
    invite: '你好 {first_name}，这是 {workspace} 客户门户的链接：{link}',
    approval: '你好 {first_name}，{item} 已准备好等待你的批准。请在此查看：{link}',
    general: '你好 {first_name}，你在 {workspace} 客户门户有一条更新：{link}',
  },
  alb: {
    invite: 'Përshëndetje {first_name}, ja lidhja juaj për portalin e klientit {workspace}: {link}',
    approval: 'Përshëndetje {first_name}, {item} është gati për miratimin tuaj. Rishikojeni këtu: {link}',
    general: 'Përshëndetje {first_name}, keni një përditësim në portalin e klientit {workspace}: {link}',
  },
};

const LOCALE_ALIASES: Record<string, string> = {
  sq: 'alb',
  al: 'alb',
};

/** Maps a BCP-47 tag (e.g. `fr-CA`, `sq-AL`) to one of our bundled template locales, or `en`. */
export const resolveTemplateLocale = (language?: string | null): string => {
  if (!language) return 'en';
  const normalized = language.trim().toLowerCase();
  if (normalized in DEFAULT_MESSAGE_TEMPLATES) return normalized;
  const base = normalized.split(/[-_]/)[0];
  const aliased = LOCALE_ALIASES[base] ?? base;
  return aliased in DEFAULT_MESSAGE_TEMPLATES ? aliased : 'en';
};

/** Returns the custom template if set, else the default in the recipient's language (fallback: English). */
export const resolveMessageTemplate = (
  templates: Partial<MessageTemplates> | null | undefined,
  choice: TemplateChoice,
  recipientLanguage?: string | null
): string => {
  if (choice === 'blank') return '';
  const custom = templates?.[choice];
  if (typeof custom === 'string' && custom.trim().length > 0) return custom;
  const locale = resolveTemplateLocale(recipientLanguage);
  return DEFAULT_MESSAGE_TEMPLATES[locale][choice];
};

const PLACEHOLDER_PATTERN = /\{(first_name|item|link|workspace|your_name)\}/g;

/**
 * Replaces supported placeholders literally in a single pass so replacement values containing
 * `$` sequences or `{other}` braces are never interpreted or substituted again.
 */
export const renderMessageTemplate = (
  template: string,
  values: Partial<Record<TemplatePlaceholder, string>>
): string =>
  template.replace(PLACEHOLDER_PATTERN, (match, key: TemplatePlaceholder) => {
    const replacement = values[key];
    return replacement !== undefined ? replacement : match;
  });

/** Replaces the visible link marker (or `{link}`) literally, or appends the URL if absent. */
export const insertLinkIntoMessage = (
  message: string,
  url: string,
  linkMarker: string
): string => {
  const trimmed = message.trim();
  if (!trimmed) return url;
  if (message.includes('{link}')) return message.split('{link}').join(url);
  if (linkMarker && message.includes(linkMarker)) return message.split(linkMarker).join(url);
  return `${message.replace(/\s+$/, '')}\n${url}`;
};

/** Extracts digits only for `wa.me/<digits>`. */
export const normalizePhoneDigits = (phone?: string | null): string =>
  (phone ?? '').replace(/\D/g, '');

/** Builds the manual WhatsApp hand-off URL. Omits the phone segment when no digits are present. */
export const buildWhatsAppUrl = (phone: string | null | undefined, text: string): string => {
  const digits = normalizePhoneDigits(phone);
  const encoded = encodeURIComponent(text);
  return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
};

/** First whitespace-separated word of a contact's name, falling back to the full trimmed string. */
export const getFirstName = (name?: string | null): string => {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return '';
  return trimmed.split(/\s+/)[0];
};

/** Returns the effective capability flags enforced by the role locks. */
export const effectiveAccessFlags = (
  role: ClientRole,
  canApprove: boolean,
  seesBilling: boolean
): AccessFlagsValue => {
  if (role === 'admin') {
    return { role, can_approve: true, sees_billing: true };
  }
  if (role === 'viewer') {
    return { role, can_approve: false, sees_billing: seesBilling };
  }
  return { role, can_approve: canApprove, sees_billing: seesBilling };
};

/** Computes the next access state when the user picks a different role. */
export const applyRoleChange = (
  nextRole: ClientRole,
  previous: AccessFlagsValue
): AccessFlagsValue => effectiveAccessFlags(nextRole, previous.can_approve, previous.sees_billing);

/** True when `lastNudge.at` falls on the same calendar day as `now` in the viewer's time zone. */
export const isNudgedToday = (
  lastNudge: LastNudge | null | undefined,
  now: Date = new Date()
): boolean => {
  if (!lastNudge?.at) return false;
  const date = new Date(lastNudge.at);
  if (Number.isNaN(date.getTime())) return false;
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
};

const TARGET_WHATSAPP_EVENT: Partial<Record<ShareLinkTargetType, ClientNotificationEvent>> = {
  approval: 'approval_request',
  change_request: 'change_request_update',
  thread: 'comment_or_reply',
};

/**
 * Returns false only when `client_whatsapp_events` explicitly disables the event matching
 * `event` (or `targetType`). Copy link stays available regardless.
 */
export const isWhatsAppEventEnabled = (
  events: Partial<Record<ClientNotificationEvent, boolean>> | null | undefined,
  targetType?: ShareLinkTargetType | null,
  event?: ClientNotificationEvent | null
): boolean => {
  if (!events) return true;
  const eventKey = event ?? (targetType ? TARGET_WHATSAPP_EVENT[targetType] : undefined);
  if (!eventKey) return true;
  return events[eventKey] !== false;
};

/** Picks the sensible initial template for a target type. */
export const defaultTemplateForTarget = (
  targetType?: ShareLinkTargetType | null,
  isInvite = false
): TemplateChoice => {
  if (targetType === 'approval') return 'approval';
  if (isInvite) return 'invite';
  return 'general';
};
