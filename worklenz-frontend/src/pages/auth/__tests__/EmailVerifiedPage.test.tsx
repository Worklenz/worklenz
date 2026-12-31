import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EmailVerifiedPage from '../EmailVerifiedPage';
import { authApiService } from '@/api/auth/auth.api.service';
import { postLoginRedirectService } from '@/services/post-login-redirect.service';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => ({
  ...(await vi.importActual('react-router-dom')),
  useNavigate: () => mockNavigate,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/api/auth/auth.api.service', () => ({ authApiService: { verifyEmail: vi.fn() } }));
vi.mock('@/utils/errorLogger', () => ({ default: { error: vi.fn() } }));
vi.mock('@/components/worklenz-loader/worklenz-loader', () => ({ WorklenzLogoLoader: () => null }));

const verifyEmail = vi.mocked(authApiService.verifyEmail);
const open = (search: string) =>
  render(
    <MemoryRouter initialEntries={[`/auth/email-verified${search}`]}>
      <EmailVerifiedPage />
    </MemoryRouter>
  );
const answer = (code: 'VERIFIED' | 'INVALID' | 'SIGN_IN_REQUIRED' | 'WRONG_ACCOUNT') =>
  verifyEmail.mockResolvedValue({ done: code === 'VERIFIED', body: { code } });

describe('EmailVerifiedPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
  });

  it.each([
    ['VERIFIED', 'Email confirmed'],
    ['INVALID', 'This link is invalid or has expired'],
    ['WRONG_ACCOUNT', 'You are signed in to a different account'],
  ] as const)('shows the outcome for %s', async (code, title) => {
    answer(code);
    open('?token=tok');
    expect(await screen.findByText(title)).toBeTruthy();
    expect(verifyEmail).toHaveBeenCalledWith('tok');
  });

  it('asks a signed-out visitor to sign in and comes back afterwards', async () => {
    answer('SIGN_IN_REQUIRED');
    open('?token=a.b');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(mockNavigate).toHaveBeenCalledWith('/auth/login');
    expect(postLoginRedirectService.consume()).toBe('/auth/email-verified?token=a.b');
  });

  it('does not call the server without a token, and never trusts the old status parameter', async () => {
    open('?status=success');
    expect(await screen.findByText('This link is invalid or has expired')).toBeTruthy();
    expect(verifyEmail).not.toHaveBeenCalled();
  });

  it('says so when the request fails', async () => {
    verifyEmail.mockRejectedValue(new Error('offline'));
    open('?token=tok');
    expect(await screen.findByText('We could not confirm your email')).toBeTruthy();
  });
});
