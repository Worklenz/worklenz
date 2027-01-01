import { beforeEach, describe, expect, it } from 'vitest';
import { EMAIL_VERIFIED_PATH, postLoginRedirectService } from './post-login-redirect.service';

describe('postLoginRedirectService', () => {
  beforeEach(() => sessionStorage.clear());

  it('returns an allowed page once', () => {
    postLoginRedirectService.store(`${EMAIL_VERIFIED_PATH}?token=t`);
    expect(postLoginRedirectService.consume()).toBe(`${EMAIL_VERIFIED_PATH}?token=t`);
    expect(postLoginRedirectService.consume()).toBeNull();
  });

  it.each(['//evil.test/auth/email-verified', 'https://evil.test', '/worklenz/home'])(
    'refuses %s',
    path => {
      postLoginRedirectService.store(path);
      expect(postLoginRedirectService.consume()).toBeNull();
    }
  );

  it('consumeIf leaves another page stored', () => {
    postLoginRedirectService.store('/worklenz/mcp/authorize?x=1');
    expect(postLoginRedirectService.consumeIf(EMAIL_VERIFIED_PATH)).toBeNull();
    expect(postLoginRedirectService.consume()).toBe('/worklenz/mcp/authorize?x=1');
  });
});
