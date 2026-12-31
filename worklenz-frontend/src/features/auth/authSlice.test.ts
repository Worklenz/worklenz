import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/utils/session-helper';
import reducer, { verifyAuthentication } from './authSlice';

vi.mock('@/api/auth/auth.api.service', () => ({ authApiService: {} }));
vi.mock('@/utils/session-helper', () => ({ setSession: vi.fn(), getUserSession: vi.fn() }));

const answer = (id: string) => ({ authenticated: true, user: { id } }) as any;
const twoChecks = () =>
  ['old', 'new'].reduce(
    (state, id) => reducer(state, verifyAuthentication.pending(id, undefined)),
    reducer(undefined, { type: 'init' })
  );

describe('verifyAuthentication', () => {
  beforeEach(() => vi.mocked(setSession).mockClear());

  it('keeps the newest session when an older check answers last', () => {
    let state = reducer(twoChecks(), verifyAuthentication.fulfilled(answer('joined'), 'new', undefined));
    state = reducer(state, verifyAuthentication.fulfilled(answer('before'), 'old', undefined));
    expect(state.user).toEqual({ id: 'joined' });
    expect(setSession).toHaveBeenCalledTimes(1);
  });

  it('ignores an older check that fails, and stays loading until the newest one settles', () => {
    let state = reducer(twoChecks(), verifyAuthentication.rejected(new Error('x'), 'old', undefined));
    expect(state.isLoading).toBe(true);
    state = reducer(state, verifyAuthentication.fulfilled(answer('joined'), 'new', undefined));
    expect(state).toMatchObject({ isLoading: false, isAuthenticated: true });
    state = reducer(state, verifyAuthentication.rejected(new Error('x'), 'old', undefined));
    expect(state.isAuthenticated).toBe(true);
  });
});
