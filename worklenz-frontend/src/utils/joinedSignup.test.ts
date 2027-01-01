import { beforeEach, describe, expect, it, vi } from 'vitest';
import { claimJoinedSignup } from './joinedSignup';

const now = Date.parse('2026-12-10T12:00:00Z');
const invitee = {
  id: 'u-1',
  signed_up_via_invitation: true,
  setup_completed: true,
  joined_date: '2026-12-10T11:59:00Z',
};

describe('claimJoinedSignup', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
  });

  it('counts a new invitee exactly once', () => {
    expect(claimJoinedSignup(invitee, { now })).toBe(true);
    expect(claimJoinedSignup(invitee, { now })).toBe(false);
  });

  it.each([
    ['someone who created a workspace and later joined another', { ...invitee, signed_up_via_invitation: false }],
    ['someone who still has to set up', { ...invitee, setup_completed: false }],
    ['an older account', { ...invitee, joined_date: '2026-12-01T00:00:00Z' }],
    ['a session without a join date', { ...invitee, joined_date: undefined }],
  ])('ignores %s', (_label, user) => {
    expect(claimJoinedSignup(user, { now })).toBe(false);
  });

  it('counts a late acceptance once, whatever the account age', () => {
    const late = { ...invitee, joined_date: '2026-12-01T00:00:00Z' };
    expect(claimJoinedSignup(late, { now, justJoined: true })).toBe(true);
    expect(claimJoinedSignup(late, { now, justJoined: true })).toBe(false);
  });
});
