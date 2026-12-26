import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NEW_PERSON_ACCESS,
  applyRoleChange,
  buildWhatsAppUrl,
  effectiveAccessFlags,
  getFirstName,
  insertLinkIntoMessage,
  isNudgedToday,
  isWhatsAppEventEnabled,
  normalizePhoneDigits,
  renderMessageTemplate,
  resolveMessageTemplate,
} from './share-helpers';

describe('access flags helpers', () => {
  it('starts new people with both flags off', () => {
    expect(DEFAULT_NEW_PERSON_ACCESS).toEqual({
      role: 'member',
      can_approve: false,
      sees_billing: false,
    });
  });

  it('locks both on for admin and can_approve off for viewer', () => {
    expect(effectiveAccessFlags('admin', false, false)).toEqual({
      role: 'admin',
      can_approve: true,
      sees_billing: true,
    });
    expect(effectiveAccessFlags('viewer', true, true)).toEqual({
      role: 'viewer',
      can_approve: false,
      sees_billing: true,
    });
    expect(effectiveAccessFlags('viewer', true, false)).toEqual({
      role: 'viewer',
      can_approve: false,
      sees_billing: false,
    });
    expect(applyRoleChange('viewer', { role: 'member', can_approve: true, sees_billing: true })).toEqual({
      role: 'viewer',
      can_approve: false,
      sees_billing: true,
    });
  });
});

describe('WhatsApp URL and phone helpers', () => {
  it('keeps digits only and omits the phone segment when empty', () => {
    expect(normalizePhoneDigits('+94 77 000-0000 (ext)')).toBe('94770000000');
    expect(buildWhatsAppUrl('+94 77 000 0000', 'Hi there\nhttps://a.test/go#1')).toBe(
      'https://wa.me/94770000000?text=Hi%20there%0Ahttps%3A%2F%2Fa.test%2Fgo%231'
    );
    expect(buildWhatsAppUrl(null, 'Hello')).toBe('https://wa.me/?text=Hello');
    expect(buildWhatsAppUrl('   ', 'Hello')).toBe('https://wa.me/?text=Hello');
  });
});

describe('message template rendering', () => {
  it('replaces placeholders literally in a single pass', () => {
    const rendered = renderMessageTemplate(
      'Hi {first_name}, {item} from {workspace} ({your_name}): {link}',
      {
        first_name: '$& {workspace}',
        item: '$1 $$ {link}',
        workspace: 'Acme $`',
        your_name: 'Sam',
        link: 'https://portal.test/go#abc$1',
      }
    );
    expect(rendered).toBe(
      'Hi $& {workspace}, $1 $$ {link} from Acme $` (Sam): https://portal.test/go#abc$1'
    );
  });

  it('uses custom templates, else recipient language default, else English', () => {
    expect(resolveMessageTemplate({ approval: 'Custom {item}' }, 'approval', 'de')).toBe(
      'Custom {item}'
    );
    expect(resolveMessageTemplate({ approval: null }, 'approval', 'de-DE')).toContain('Freigabe');
    expect(resolveMessageTemplate({ invite: null }, 'invite', 'sq-AL')).toContain('Përshëndetje');
    expect(resolveMessageTemplate({ general: null }, 'general', 'xx-ZZ')).toContain(
      'Hi {first_name}, you have an update'
    );
    expect(resolveMessageTemplate({ general: 'Custom' }, 'blank', 'fr')).toBe('');
  });

  it('inserts or appends the link literally', () => {
    expect(
      insertLinkIntoMessage('Review here: [sign-in link]', 'https://p.test/go#$1', '[sign-in link]')
    ).toBe('Review here: https://p.test/go#$1');
    expect(
      insertLinkIntoMessage('Review here: {link}', 'https://p.test/go#$&', '[sign-in link]')
    ).toBe('Review here: https://p.test/go#$&');
    expect(
      insertLinkIntoMessage('Please review.', 'https://p.test/go#1', '[sign-in link]')
    ).toBe('Please review.\nhttps://p.test/go#1');
  });

  it('extracts the first name cleanly', () => {
    expect(getFirstName('  Ada Lovelace ')).toBe('Ada');
    expect(getFirstName('Cher')).toBe('Cher');
    expect(getFirstName('')).toBe('');
  });
});

describe('nudges and WhatsApp event gating', () => {
  it('detects nudges from today in the viewer local time zone', () => {
    const now = new Date(2026, 11, 25, 14, 0, 0);
    const sameDay = new Date(2026, 11, 25, 0, 5, 0).toISOString();
    const yesterday = new Date(2026, 11, 24, 23, 55, 0).toISOString();

    expect(isNudgedToday({ at: sameDay, by_name: 'Sam', channel: 'copy', contact_name: 'Ada' }, now)).toBe(true);
    expect(isNudgedToday({ at: yesterday, by_name: 'Sam', channel: 'copy', contact_name: 'Ada' }, now)).toBe(false);
    expect(isNudgedToday(null, now)).toBe(false);
    expect(isNudgedToday({ at: 'not-a-date', by_name: 'Sam', channel: 'copy', contact_name: 'Ada' }, now)).toBe(false);
  });

  it('maps target types and explicit events to client_whatsapp_events keys', () => {
    const events = {
      approval_request: false,
      change_request_update: true,
      comment_or_reply: false,
      access_changes: false,
    };
    expect(isWhatsAppEventEnabled(events, 'approval')).toBe(false);
    expect(isWhatsAppEventEnabled(events, 'change_request')).toBe(true);
    expect(isWhatsAppEventEnabled(events, 'thread')).toBe(false);
    expect(isWhatsAppEventEnabled(events, null)).toBe(true);
    expect(isWhatsAppEventEnabled(events, null, 'access_changes')).toBe(false);
    expect(isWhatsAppEventEnabled({ access_changes: true }, null, 'access_changes')).toBe(true);
    expect(isWhatsAppEventEnabled(undefined, 'approval')).toBe(true);
  });
});
