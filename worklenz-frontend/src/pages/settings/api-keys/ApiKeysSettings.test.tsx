import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import dayjs from 'dayjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiKeysApiService } from '@/api/api-keys/api-keys.api.service';
import { copyToClipboard } from '@/utils/copy-to-clipboard';
import { getApiKeyStatus, getExpiresAt, getPublicApiBaseUrl } from './api-key-utils';
import ApiKeysSettings from './ApiKeysSettings';

const mocks = vi.hoisted(() => ({
  t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  session: {} as Record<string, unknown>,
  isAdmin: false,
  logged: vi.fn(),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: () => mocks.session,
    isOwnerOrAdmin: () => mocks.isAdmin,
  }),
}));
vi.mock('@/utils/errorLogger', () => ({ default: { error: mocks.logged } }));
vi.mock('@/utils/copy-to-clipboard', () => ({ copyToClipboard: vi.fn() }));
vi.mock('@/api/api-keys/api-keys.api.service', () => ({
  apiKeysApiService: { listOwn: vi.fn(), listTeam: vi.fn(), create: vi.fn(), revoke: vi.fn() },
}));

const RAW_KEY = 'wlz_pat_the-full-secret-key';
const api = vi.mocked(apiKeysApiService);
const ok = (body: unknown) => ({ done: true, body }) as never;
const key = (name: string, extra = {}) => ({
  id: name,
  name,
  key_prefix: 'wlz_pat_abcd',
  scopes: ['read'],
  created_at: '2026-01-01T00:00:00.000Z',
  expires_at: null,
  last_used_at: null,
  revoked_at: null,
  ...extra,
});

const openAndSubmit = async (name = 'Zapier') => {
  fireEvent.click(await screen.findByRole('button', { name: /Create API key/ }));
  if (name) fireEvent.change(await screen.findByLabelText('Name'), { target: { value: name } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
  });
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session = {};
  mocks.isAdmin = false;
  api.listOwn.mockResolvedValue(ok([]));
  api.listTeam.mockResolvedValue(ok([]));
});

describe('ApiKeysSettings', () => {
  it('creates a key, shows it once, and forgets it when closed', async () => {
    api.create.mockResolvedValue(ok({ ...key('Zapier'), key: RAW_KEY }));
    vi.mocked(copyToClipboard).mockResolvedValue(true);
    render(<ApiKeysSettings />);
    await openAndSubmit(' Zapier ');

    expect(api.create).toHaveBeenCalledWith({
      name: 'Zapier',
      scopes: ['read'],
      expires_at: expect.any(String),
    });
    expect(await screen.findByDisplayValue(RAW_KEY)).toBeInTheDocument();
    // Escape must not throw the only copy away.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', keyCode: 27 });
    expect(screen.getByDisplayValue(RAW_KEY)).toBeInTheDocument();

    const dialog = screen.getByRole('dialog');
    fireEvent.click([...dialog.querySelectorAll('button')].find(b => b.textContent === 'Copy')!);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(copyToClipboard).toHaveBeenCalledWith(RAW_KEY);

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByDisplayValue(RAW_KEY)).not.toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(RAW_KEY);
  });

  it('keeps a new key on screen when the list refresh fails', async () => {
    api.create.mockResolvedValue(ok({ ...key('Zapier'), key: RAW_KEY }));
    api.listOwn.mockResolvedValueOnce(ok([])).mockRejectedValue(new Error('offline'));
    render(<ApiKeysSettings />);
    await openAndSubmit();

    expect(await screen.findByText('Could not load the API keys.')).toBeInTheDocument();
    expect(screen.getByDisplayValue(RAW_KEY)).toBeInTheDocument();
    expect(JSON.stringify(mocks.logged.mock.calls)).not.toContain(RAW_KEY);
  });

  it('asks for a name before creating', async () => {
    render(<ApiKeysSettings />);
    await openAndSubmit('');
    expect(await screen.findByText('Enter a name.')).toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('explains a plan refusal', async () => {
    api.create.mockRejectedValue({ response: { data: { body: { code: 'plan_required' } } } });
    render(<ApiKeysSettings />);
    await openAndSubmit();
    expect(await screen.findByText('Your plan does not include API access.')).toBeInTheDocument();
  });

  it('offers revoke only on active keys, and reloads after revoking', async () => {
    api.listOwn.mockResolvedValue(
      ok([key('Live'), key('Old', { revoked_at: '2026-01-02T00:00:00.000Z' })])
    );
    api.revoke.mockResolvedValue(ok({ id: 'Live' }));
    render(<ApiKeysSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Live' }));
    expect(screen.queryByRole('button', { name: 'Revoke Old' })).not.toBeInTheDocument();

    const confirm = await screen.findAllByRole('button', { name: 'Revoke' });
    await act(async () => {
      fireEvent.click(confirm[confirm.length - 1]);
    });
    expect(api.revoke).toHaveBeenCalledWith('Live');
    expect(api.listOwn).toHaveBeenCalledTimes(2);
  });

  it('shows team keys to owners and admins only', async () => {
    const { unmount } = render(<ApiKeysSettings />);
    await screen.findByText('You have no API keys in this team.');
    expect(api.listTeam).not.toHaveBeenCalled();
    expect(screen.queryByText('All team keys')).not.toBeInTheDocument();
    unmount();

    mocks.isAdmin = true;
    api.listTeam.mockResolvedValue(
      ok([key('Theirs', { user_name: 'Pat O&#x27;Neil', user_email: 'pat@example.com' })])
    );
    render(<ApiKeysSettings />);
    fireEvent.click(await screen.findByText('All team keys'));
    expect(await screen.findByText("Pat O'Neil")).toBeInTheDocument();
  });

  it('does not load keys or offer creation to guests', () => {
    mocks.session = { is_guest: true };
    render(<ApiKeysSettings />);
    expect(screen.getByText('Guests cannot create API keys.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create API key/ })).not.toBeInTheDocument();
    expect(api.listOwn).not.toHaveBeenCalled();
  });
});

describe('api key helpers', () => {
  it('works out the status', () => {
    const now = Date.parse('2026-06-01T00:00:00Z');
    const past = '2026-05-01T00:00:00Z';
    expect(getApiKeyStatus({ expires_at: null, revoked_at: null }, now)).toBe('active');
    expect(getApiKeyStatus({ expires_at: past, revoked_at: null }, now)).toBe('expired');
    expect(getApiKeyStatus({ expires_at: past, revoked_at: past }, now)).toBe('revoked');
  });

  it('works out the expiry', () => {
    const now = dayjs('2026-06-01T10:00:00Z');
    expect(getExpiresAt('never')).toBeNull();
    expect(getExpiresAt('30', null, now)).toBe(now.add(30, 'day').toISOString());
    expect(getExpiresAt('custom', now)).toBe(now.endOf('day').toISOString());
  });

  it('builds the API address', () => {
    expect(getPublicApiBaseUrl('https://api.example.com/')).toBe('https://api.example.com/v1');
    expect(getPublicApiBaseUrl('')).toBe(`${window.location.origin}/v1`);
  });
});
