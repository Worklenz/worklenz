import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AccountSetup from './account-setup';
import { profileSettingsApiService } from '@/api/settings/profile/profile-settings.api.service';
import { projectTemplatesApiService } from '@/api/project-templates/project-templates.api.service';
import { invitationRedirectService } from '@/services/invitation-redirect.service';
import { postLoginRedirectService } from '@/services/post-login-redirect.service';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

const mockDispatch = vi.fn();
vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mockDispatch,
}));

vi.mock('react-i18next', async () => {
  const actual = await vi.importActual<typeof import('react-i18next')>('react-i18next');
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, opts?: string | { defaultValue?: string }) =>
        typeof opts === 'string' ? opts : (opts?.defaultValue ?? key),
      i18n: { changeLanguage: vi.fn() },
    }),
  };
});

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: vi.fn() }),
}));

vi.mock('@/hooks/useDoumentTItle', () => ({
  useDocumentTitle: vi.fn(),
}));

vi.mock('@/features/auth/authSlice', () => ({
  verifyAuthentication: vi.fn(() => ({ type: 'verify' })),
}));

vi.mock('@/features/user/userSlice', () => ({
  setUser: vi.fn(() => ({ type: 'setUser' })),
}));

vi.mock('@/utils/session-helper', () => ({
  getUserSession: vi.fn(() => ({ email: 'new@example.com', name: 'New User', subscription_type: 'FREE' })),
  setSession: vi.fn(),
}));

vi.mock('@/utils/errorLogger', () => ({
  default: { error: vi.fn() },
}));

vi.mock('@/services/alerts/alertService', () => ({
  default: { error: vi.fn() },
}));

vi.mock('@/api/settings/profile/profile-settings.api.service', () => ({
  profileSettingsApiService: { setupAccount: vi.fn() },
}));

vi.mock('@/api/project-templates/project-templates.api.service', () => ({
  projectTemplatesApiService: { setupAccount: vi.fn() },
}));

vi.mock('@/api/settings/language-timezones/language-timezones-api.service', () => ({
  timezonesApiService: { update: vi.fn().mockResolvedValue({}) },
}));

vi.mock('@/services/invitation-redirect.service', () => ({
  invitationRedirectService: { getPendingInvitation: vi.fn(() => null) },
}));

vi.mock('@/services/post-login-redirect.service', () => ({
  postLoginRedirectService: { consume: vi.fn(() => null) },
}));

vi.mock('@/components/account-setup/organization-step', () => ({
  OrganizationStep: () => <div>Organization Step</div>,
}));

vi.mock('@/components/account-setup/project-step', () => ({
  ProjectStep: () => <div>Project Step</div>,
}));

vi.mock('@/components/account-setup/members-step', () => ({
  default: () => <div>Members Step</div>,
}));

interface ISetupState {
  currentStep: number;
  organizationName: string;
  projectName: string;
  templateId: string | null;
  teamMembers: Array<{ value: string }>;
}

const renderSetup = (setupState: ISetupState) => {
  const store = configureStore({
    reducer: {
      accountSetupReducer: () => setupState,
      localesReducer: () => ({ lng: 'en' }),
      themeReducer: () => ({ mode: 'light' }),
    },
  });

  return render(
    <Provider store={store}>
      <MemoryRouter>
        <AccountSetup />
      </MemoryRouter>
    </Provider>
  );
};

describe('AccountSetup post-setup redirect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDispatch.mockReturnValue({
      unwrap: vi.fn().mockResolvedValue({
        authenticated: true,
        user: { id: 'u1', email: 'new@example.com', setup_completed: false },
      }),
    });
    vi.mocked(invitationRedirectService.getPendingInvitation).mockReturnValue(null);
    vi.mocked(postLoginRedirectService.consume).mockReturnValue(null);
  });

  it('redirects to stored MCP authorize return path preserving query string after completing setup', async () => {
    const returnPath = '/worklenz/mcp/authorize?client_id=c1&state=s1&code_challenge=cc';
    vi.mocked(postLoginRedirectService.consume).mockReturnValue(returnPath);
    vi.mocked(profileSettingsApiService.setupAccount).mockResolvedValue({
      done: true,
      body: { id: 'proj-1' },
    } as never);

    renderSetup({
      currentStep: 2,
      organizationName: 'Acme Team',
      projectName: 'First Project',
      templateId: null,
      teamMembers: [],
    });

    fireEvent.click(screen.getByRole('button', { name: 'continue' }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith(returnPath, { replace: true });
    });
    expect(postLoginRedirectService.consume).toHaveBeenCalledTimes(1);
  });

  it('redirects to stored MCP authorize return path after skipping team invites', async () => {
    const returnPath = '/worklenz/mcp/authorize?client_id=c1&redirect_uri=https%3A%2F%2Fexample.com';
    vi.mocked(postLoginRedirectService.consume).mockReturnValue(returnPath);
    vi.mocked(profileSettingsApiService.setupAccount).mockResolvedValue({
      done: true,
      body: { id: 'proj-2' },
    } as never);

    renderSetup({
      currentStep: 2,
      organizationName: 'Acme Team',
      projectName: 'First Project',
      templateId: null,
      teamMembers: [],
    });

    fireEvent.click(screen.getByRole('button', { name: 'skipForNow' }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith(returnPath, { replace: true });
    });
  });

  it('redirects to stored MCP authorize return path after completing setup with a template', async () => {
    const returnPath = '/worklenz/mcp/authorize?client_id=c2&state=tpl';
    vi.mocked(postLoginRedirectService.consume).mockReturnValue(returnPath);
    vi.mocked(projectTemplatesApiService.setupAccount).mockResolvedValue({
      done: true,
      body: { id: 'proj-3' },
    } as never);

    renderSetup({
      currentStep: 1,
      organizationName: 'Acme Team',
      projectName: '',
      templateId: 'tpl-1',
      teamMembers: [],
    });

    fireEvent.click(screen.getByRole('button', { name: 'continue' }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith(returnPath, { replace: true });
    });
  });

  it('prioritizes a pending invitation over the stored MCP authorize return path', async () => {
    const inviteUrl = '/invite/team/tok-9';
    vi.mocked(invitationRedirectService.getPendingInvitation).mockReturnValue({
      token: 'tok-9',
      type: 'team',
      url: inviteUrl,
    });
    vi.mocked(postLoginRedirectService.consume).mockReturnValue('/worklenz/mcp/authorize?client_id=c1');
    vi.mocked(profileSettingsApiService.setupAccount).mockResolvedValue({
      done: true,
      body: { id: 'proj-4' },
    } as never);

    renderSetup({
      currentStep: 2,
      organizationName: 'Acme Team',
      projectName: 'First Project',
      templateId: null,
      teamMembers: [],
    });

    fireEvent.click(screen.getByRole('button', { name: 'continue' }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith(inviteUrl);
    });
    expect(postLoginRedirectService.consume).not.toHaveBeenCalled();
  });

  it('opens the newly created project when neither invitation nor return path is stored', async () => {
    vi.mocked(profileSettingsApiService.setupAccount).mockResolvedValue({
      done: true,
      body: { id: 'proj-5' },
    } as never);

    renderSetup({
      currentStep: 2,
      organizationName: 'Acme Team',
      projectName: 'First Project',
      templateId: null,
      teamMembers: [],
    });

    fireEvent.click(screen.getByRole('button', { name: 'continue' }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith(
        '/worklenz/projects/proj-5?tab=tasks-list&pinned_tab=tasks-list'
      );
    });
  });
});
