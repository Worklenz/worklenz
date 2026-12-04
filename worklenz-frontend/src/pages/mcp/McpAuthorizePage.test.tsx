import { fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { mcpOAuthApiService } from '@/api/mcp/mcp-oauth.api.service';
import McpAuthorizePage from './McpAuthorizePage';

const mocks = vi.hoisted(() => ({ verify: vi.fn(), dispatch: (action: unknown) => action }));

vi.mock('@/features/auth/authSlice', () => ({ verifyAuthentication: mocks.verify }));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => mocks.dispatch }));
vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: () => 'light' }));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => null }) }));
vi.mock('@/hooks/useDoumentTItle', () => ({ useDocumentTitle: () => undefined }));
vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: vi.fn() }),
}));
vi.mock('@/api/mcp/mcp-oauth.api.service', () => ({
  mcpOAuthApiService: { preview: vi.fn(), approve: vi.fn(), deny: vi.fn() },
}));

const i18n = i18next.createInstance();
const url =
  '/worklenz/mcp/authorize?client_id=c&redirect_uri=https%3A%2F%2Fexample.com%2Fcb' +
  '&response_type=code&code_challenge=x&code_challenge_method=S256';

const renderPage = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[url]}>
        <McpAuthorizePage />
      </MemoryRouter>
    </I18nextProvider>
  );

const settle = () => new Promise(resolve => setTimeout(resolve, 100));

describe('McpAuthorizePage', () => {
  beforeAll(async () => {
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: {} } });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Verifying the session reapplies the user's language, even when it has not changed.
    mocks.verify.mockImplementation(() => ({
      unwrap: async () => {
        // Stops a regression from looping for ever.
        if (mocks.verify.mock.calls.length > 5) return new Promise(() => {});
        await i18n.changeLanguage('en');
        return { user: {} };
      },
    }));
  });

  it('checks the session and the request once when verifying reapplies the language', async () => {
    vi.mocked(mcpOAuthApiService.preview).mockResolvedValue({
      done: false,
      message: 'Unknown client.',
      body: null as never,
    });

    renderPage();

    expect(await screen.findByText('Unknown client.')).toBeInTheDocument();
    await settle();
    expect(mocks.verify).toHaveBeenCalledTimes(1);
    expect(mcpOAuthApiService.preview).toHaveBeenCalledTimes(1);
  });

  it('says the request could not be checked when the preview fails', async () => {
    vi.mocked(mcpOAuthApiService.preview).mockRejectedValue(new Error('offline'));

    renderPage();

    expect(
      await screen.findByText("We couldn't check this request. Please try again.")
    ).toBeInTheDocument();
  });

  it('warns about permanent deletion only while read and write access is selected', async () => {
    vi.mocked(mcpOAuthApiService.preview).mockResolvedValue({
      done: true,
      body: {
        client_name: 'Assistant',
        redirect_host: 'example.com',
        requested_scopes: ['read', 'write'],
        allowed: true,
        workspace_name: 'Acme',
      } as never,
    });

    renderPage();

    expect(await screen.findByText('Acme')).toBeInTheDocument();
    expect(screen.queryByText(/permanently delete tasks/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Read and write/ }));
    expect(screen.getByText(/permanently delete tasks/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /^Read only/ }));
    expect(screen.queryByText(/permanently delete tasks/)).not.toBeInTheDocument();
  });
});
