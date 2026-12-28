import { useEffect } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import IntegrationsSettings from './IntegrationsSettings';
import { getAddonSlotItems } from '@/addons/addon-slots';
import { slackApiService } from '@/api/slack/slack.api.service';
import { githubApiService } from '@/api/github/github.api.service';
import { mcpConnectionsApiService } from '@/api/mcp/mcp-connections.api.service';
import {
  IntegrationDetail,
  useIntegrationSource,
} from '@/components/integration-center/integration-center-context';
import type { SlackConnectionState } from '@/components/settings/integrations/SlackIntegration';
import type { GithubConnectionState } from '@/components/github/GithubIntegrationCard';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
const navigate = vi.fn();
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }));
vi.mock('@/api/mcp/mcp-connections.api.service', () => ({
  mcpConnectionsApiService: { list: vi.fn() },
}));
const getCurrentSession = vi.fn();
const isOwnerOrAdmin = vi.fn();
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession, isOwnerOrAdmin }),
}));
vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: vi.fn() }),
}));
vi.mock('@/addons/addon-slots', () => ({ getAddonSlotItems: vi.fn() }));
vi.mock('@/api/slack/slack.api.service', () => ({
  slackApiService: {
    getProjectChannelConfigs: vi.fn(),
    getStatus: vi.fn(),
    getInstallUrl: vi.fn(),
    updateChannelConfig: vi.fn(),
    sendTestNotification: vi.fn(),
  },
}));
vi.mock('@/api/github/github.api.service', () => ({
  githubApiService: { getProjectRepositories: vi.fn() },
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => vi.fn() }));
vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: () => true }));
const projectPermissions = { settings: true };
vi.mock('@/hooks/useProjectPermissions', () => ({
  useProjectPermissions: () => ({ permissions: projectPermissions }),
}));
vi.mock('@/lib/project/software-project', () => ({ isSoftwareProjectType: () => true }));
vi.mock('@/components/projects/integrations/SlackProjectQuickAddModal', () => ({
  SlackProjectQuickAddModal: ({
    open,
    projectId,
    editingChannel,
  }: {
    open: boolean;
    projectId: string;
    editingChannel?: { slackChannelName: string } | null;
  }) =>
    open ? (
      <div>
        {editingChannel
          ? `Editing: #${editingChannel.slackChannelName}`
          : `Slack setup: ${projectId}`}
      </div>
    ) : null,
}));
vi.mock('@/components/settings/integrations/SlackIntegration', () => ({
  SlackIntegration: ({
    onStatusChange,
  }: {
    onStatusChange?: (state: SlackConnectionState) => void;
  }) => {
    useEffect(() => {
      onStatusChange?.({
        hasBusinessAccess: true,
        connected: true,
        workspaceName: 'Acme',
        activeChannelCount: 1,
      });
    }, [onStatusChange]);
    return <div>Slack integration</div>;
  },
}));
vi.mock('@/components/github/GithubIntegrationCard', () => ({
  GithubIntegrationCard: ({
    onStatusChange,
  }: {
    onStatusChange?: (state: GithubConnectionState) => void;
  }) => {
    useEffect(() => {
      onStatusChange?.({
        loading: false,
        failed: false,
        status: { configured: true, connected: false, can_manage: true, integration: null },
      });
    }, [onStatusChange]);
    return <div>GitHub integration</div>;
  },
}));

const list = () => screen.getByRole('navigation');
const openEntry = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(within(list()).getByRole('button', { name }));

describe('IntegrationsSettings', () => {
  const mockMcp = (payload: Record<string, unknown> = {}) =>
    vi.mocked(mcpConnectionsApiService.list).mockResolvedValue({
      done: true,
      body: { can_use_mcp: true, is_guest: false, my_connections: [], ...payload },
    } as never);

  beforeEach(() => {
    vi.mocked(getAddonSlotItems).mockReturnValue([]);
    getCurrentSession.mockReturnValue({
      deployment_mode: 'cloud',
      business_features_enabled: true,
    });
    isOwnerOrAdmin.mockReturnValue(true);
    projectPermissions.settings = true;
    navigate.mockClear();
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: true } as never);
    vi.mocked(slackApiService.getProjectChannelConfigs).mockReset();
    vi.mocked(githubApiService.getProjectRepositories).mockReset();
    mockMcp();
  });

  it('groups team connections, opens details and supports search', async () => {
    const user = userEvent.setup();
    render(<IntegrationsSettings />);
    const connected = await within(list()).findByRole('region', { name: 'Connected' });
    expect(within(connected).getByRole('button', { name: 'Slack' })).toBeInTheDocument();
    expect(within(connected).getByText('Acme')).toBeInTheDocument();
    expect(within(list()).getByRole('region', { name: 'Available' })).toHaveTextContent('GitHub');

    await openEntry(user, 'Slack');
    expect(screen.getByText('Slack integration')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All integrations' }));
    expect(screen.queryByText('Slack integration')).not.toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: 'Search integrations' }), 'unknown');
    expect(screen.getByText('No integrations found.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(within(list()).getByRole('button', { name: 'GitHub' })).toBeInTheDocument();
  });

  it('shows the BETA badge on the Integration Center header and hides it when hideTitle is set', () => {
    // Use self-hosted mode so the separate MCP entry badge cannot match this assertion.
    getCurrentSession.mockReturnValue({ deployment_mode: 'self_hosted' });
    const { rerender } = render(<IntegrationsSettings />);
    const heading = screen.getByRole('heading', { name: 'Integration Center' });
    expect(within(heading.parentElement as HTMLElement).getByText('BETA')).toBeInTheDocument();

    rerender(<IntegrationsSettings hideTitle />);
    expect(screen.queryByRole('heading', { name: 'Integration Center' })).not.toBeInTheDocument();
    expect(screen.queryByText('BETA')).not.toBeInTheDocument();
  });

  it('opens AI assistant settings from the detail panel', async () => {
    const user = userEvent.setup();
    render(<IntegrationsSettings />);
    expect(
      within(list()).getByRole('button', { name: 'AI Assistants (MCP)' })
    ).toHaveAccessibleDescription(/BETA/);
    await openEntry(user, 'AI Assistants (MCP)');
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'AI Assistants (MCP)' })).getByText('BETA')
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Manage connections' }));
    expect(navigate).toHaveBeenCalledWith('/worklenz/settings/ai-assistants');
  });

  it('shows the connection count and filters by the AI assistants category', async () => {
    const user = userEvent.setup();
    mockMcp({ my_connections: [{ id: '1' }, { id: '2' }] });
    render(<IntegrationsSettings />);
    expect(await within(list()).findByText('Your connections: {{total}}')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'AI assistants' }));
    expect(screen.getByRole('button', { name: 'AI assistants' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(list()).queryByRole('button', { name: 'Slack' })).not.toBeInTheDocument();
  });

  it('offers plans and connection management when the plan does not include MCP', async () => {
    const user = userEvent.setup();
    mockMcp({ can_use_mcp: false });
    render(<IntegrationsSettings />);
    expect(await within(list()).findByText('Unavailable on this plan')).toBeInTheDocument();
    await openEntry(user, 'AI Assistants (MCP)');
    await user.click(screen.getByRole('button', { name: 'View plans' }));
    expect(navigate).toHaveBeenLastCalledWith('/worklenz/admin-center/billing');
    await user.click(screen.getByRole('button', { name: 'Manage connections' }));
    expect(navigate).toHaveBeenLastCalledWith('/worklenz/settings/ai-assistants');
  });

  it('keeps the entry usable when the MCP status cannot be loaded', async () => {
    vi.mocked(mcpConnectionsApiService.list).mockRejectedValue(new Error('unavailable'));
    render(<IntegrationsSettings />);
    expect(await within(list()).findByText('Status unavailable')).toBeInTheDocument();
    expect(within(list()).getByRole('button', { name: 'AI Assistants (MCP)' })).toBeInTheDocument();
  });

  it('leaves MCP out on self-hosted deployments', async () => {
    getCurrentSession.mockReturnValue({ deployment_mode: 'self_hosted' });
    render(<IntegrationsSettings />);
    await within(list()).findByRole('button', { name: 'Slack' });
    expect(screen.queryByText('AI Assistants (MCP)')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'AI assistants' })).not.toBeInTheDocument();
  });

  it('filters entries by category', async () => {
    const user = userEvent.setup();
    render(<IntegrationsSettings />);
    await user.click(await screen.findByRole('button', { name: 'Communication' }));
    expect(within(list()).getByRole('button', { name: 'Slack' })).toBeInTheDocument();
    expect(within(list()).queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Communication' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('lists add-on entries in the same catalog', async () => {
    const user = userEvent.setup();
    const Factory = () => {
      useIntegrationSource('factory', {
        entries: [
          {
            id: 'jira',
            name: 'Jira Import',
            description: 'Import Jira issues',
            icon: null,
            category: 'import',
            status: 'available',
          },
        ],
      });
      return <IntegrationDetail id="jira">Jira detail</IntegrationDetail>;
    };
    vi.mocked(getAddonSlotItems).mockReturnValue([{ key: 'factory', component: Factory }]);
    render(<IntegrationsSettings />);
    await user.type(screen.getByRole('searchbox', { name: 'Search integrations' }), 'jira');
    expect(within(list()).queryByRole('button', { name: 'Slack' })).not.toBeInTheDocument();
    await openEntry(user, 'Jira Import');
    expect(screen.getByText('Jira detail')).toBeInTheDocument();
  });

  it('puts project connections first and opens Slack channel setup', async () => {
    const user = userEvent.setup();
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [{ id: 'c1', isActive: true, slackChannelName: 'general', notificationTypes: [] }],
    } as never);
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({
      done: true,
      body: { connected: true, linked: [] },
    } as never);
    render(<IntegrationsSettings projectId="project-1" />);
    const project = await within(list()).findByRole('region', { name: 'In this project' });
    expect(within(project).getByText('#general')).toBeInTheDocument();
    expect(within(list()).getByRole('region', { name: 'Available' })).toHaveTextContent('GitHub');
    expect(within(list()).queryByText('AI Assistants (MCP)')).not.toBeInTheDocument();

    await openEntry(user, 'Slack');
    expect(screen.getByText('Configured for this project')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add project channel' })).toHaveClass(
      'ant-btn-primary'
    );
    await user.click(screen.getByRole('button', { name: 'Add project channel' }));
    expect(screen.getByText('Slack setup: project-1')).toBeInTheDocument();
  });

  it('manages project channels without leaving the project', async () => {
    const user = userEvent.setup();
    const general = {
      id: 'c1',
      isActive: true,
      slackChannelName: 'general',
      slackChannelId: 's1',
      notificationTypes: ['task_created'],
    };
    const releases = { ...general, id: 'c2', isActive: false, slackChannelName: 'releases' };
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [general, releases],
    } as never);
    vi.mocked(slackApiService.sendTestNotification).mockResolvedValue({ done: true } as never);
    vi.mocked(slackApiService.updateChannelConfig).mockResolvedValue(undefined as never);
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({
      done: true,
      body: { connected: false, linked: [] },
    } as never);
    render(<IntegrationsSettings projectId="project-1" />);
    // Wait until Slack has moved into the project group before opening it.
    await within(list()).findByRole('region', { name: 'In this project' });
    await openEntry(user, 'Slack');

    const generalRow = await screen.findByRole('listitem', { name: '#general' });
    await user.click(within(generalRow).getByRole('button', { name: 'Send test' }));
    expect(slackApiService.sendTestNotification).toHaveBeenCalledWith('c1');
    expect(await screen.findByText('Test message sent to #{{channel}}')).toBeInTheDocument();

    await user.click(within(generalRow).getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('Editing: #general')).toBeInTheDocument();

    const releasesRow = screen.getByRole('listitem', { name: '#releases' });
    expect(within(releasesRow).getByText('Off')).toBeInTheDocument();
    await user.click(within(releasesRow).getByRole('button', { name: 'Turn on' }));
    expect(slackApiService.updateChannelConfig).toHaveBeenCalledWith('c2', { isActive: true });

    await user.click(within(generalRow).getByRole('button', { name: 'Turn off' }));
    // The confirmation's own button is the last "Turn off".
    const turnOffButtons = await screen.findAllByRole('button', { name: 'Turn off' });
    expect(turnOffButtons.length).toBeGreaterThan(1);
    await user.click(turnOffButtons[turnOffButtons.length - 1]);
    expect(slackApiService.updateChannelConfig).toHaveBeenCalledWith('c1', { isActive: false });
  });

  it('shows channels read-only to people without project settings access', async () => {
    const user = userEvent.setup();
    projectPermissions.settings = false;
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [{ id: 'c1', isActive: true, slackChannelName: 'general', notificationTypes: [] }],
    } as never);
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({
      done: true,
      body: { connected: false, linked: [] },
    } as never);
    render(<IntegrationsSettings projectId="project-1" />);
    await within(list()).findByRole('region', { name: 'In this project' });
    await openEntry(user, 'Slack');
    const row = await screen.findByRole('listitem', { name: '#general' });
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    expect(
      await screen.findByText(
        'Ask a project manager to add or change this project’s Slack channels.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add project channel' })).not.toBeInTheDocument();
  });

  it('shows a project whose channels are all off as needing attention', async () => {
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [{ id: 'c1', isActive: false, slackChannelName: 'general', notificationTypes: [] }],
    } as never);
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({
      done: true,
      body: { connected: false, linked: [] },
    } as never);
    render(<IntegrationsSettings projectId="project-1" />);
    const project = await within(list()).findByRole('region', { name: 'In this project' });
    expect(within(project).getByText('#general')).toBeInTheDocument();
  });

  it('opens entry details with the keyboard', async () => {
    const user = userEvent.setup();
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [],
    } as never);
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({
      done: true,
      body: { connected: false, linked: [] },
    } as never);
    render(<IntegrationsSettings projectId="project-1" />);
    within(list()).getByRole('button', { name: 'GitHub' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Manage project repositories' })).toBeInTheDocument();
  });

  it('reports unknown project statuses with a retry', async () => {
    const user = userEvent.setup();
    vi.mocked(slackApiService.getProjectChannelConfigs).mockRejectedValue(new Error('unavailable'));
    vi.mocked(githubApiService.getProjectRepositories).mockRejectedValue(new Error('unavailable'));
    render(<IntegrationsSettings projectId="project-1" />);
    expect(await within(list()).findAllByText('Status unavailable')).toHaveLength(2);
    expect(
      within(list()).queryByRole('region', { name: 'In this project' })
    ).not.toBeInTheDocument();
    await openEntry(user, 'GitHub');
    expect(
      screen.getByText('Some project connection statuses could not be loaded.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  const openProjectSlack = async (user: ReturnType<typeof userEvent.setup>) => {
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({
      done: true,
      body: { connected: false, linked: [] },
    } as never);
    render(<IntegrationsSettings projectId="project-1" />);
    await openEntry(user, 'Slack');
  };

  it('locks project Slack setup when the plan does not include it', async () => {
    const user = userEvent.setup();
    getCurrentSession.mockReturnValue({ deployment_mode: 'cloud', subscription_type: 'FREE' });
    await openProjectSlack(user);
    expect(screen.getByText('Slack integration requires a Business plan.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View plans' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add project channel' })).not.toBeInTheDocument();
    expect(slackApiService.getProjectChannelConfigs).not.toHaveBeenCalled();
  });

  it('connects the Slack workspace from the project and continues to channel setup', async () => {
    const user = userEvent.setup();
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [],
    } as never);
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: false } as never);
    vi.mocked(slackApiService.getInstallUrl).mockResolvedValue({
      url: 'https://slack.test/install',
    } as never);
    const popup = { closed: false };
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as Window);
    await openProjectSlack(user);
    expect(await screen.findByText('Choose a channel for this project')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Connect Slack workspace/ }));
    expect(open).toHaveBeenCalledWith(
      'https://slack.test/install',
      'slack-auth',
      expect.any(String)
    );
    expect(navigate).not.toHaveBeenCalled();

    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: true } as never);
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: window.location.origin,
        data: { type: 'SLACK_AUTH_SUCCESS' },
      })
    );
    expect(await screen.findByText('Slack setup: project-1')).toBeInTheDocument();
    open.mockRestore();
  });

  it('still continues to channel setup when the refresh after connecting is retried', async () => {
    const user = userEvent.setup();
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [],
    } as never);
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: false } as never);
    vi.mocked(slackApiService.getInstallUrl).mockResolvedValue({
      url: 'https://slack.test/install',
    } as never);
    const open = vi.spyOn(window, 'open').mockReturnValue({ closed: false } as Window);
    await openProjectSlack(user);
    await user.click(await screen.findByRole('button', { name: /Connect Slack workspace/ }));

    vi.mocked(slackApiService.getStatus).mockRejectedValueOnce(new Error('unavailable'));
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: window.location.origin,
        data: { type: 'SLACK_AUTH_SUCCESS' },
      })
    );
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByText('Slack setup: project-1')).not.toBeInTheDocument();

    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: true } as never);
    await user.click(retry);
    expect(await screen.findByText('Slack setup: project-1')).toBeInTheDocument();
    open.mockRestore();
  });

  it('explains a blocked Slack pop-up instead of waiting forever', async () => {
    const user = userEvent.setup();
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [],
    } as never);
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: false } as never);
    vi.mocked(slackApiService.getInstallUrl).mockResolvedValue({
      url: 'https://slack.test/install',
    } as never);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await openProjectSlack(user);
    const connect = await screen.findByRole('button', { name: /Connect Slack workspace/ });
    await user.click(connect);
    expect(
      await screen.findByText('Allow pop-ups for Worklenz in your browser, then try again.')
    ).toBeInTheDocument();
    expect(connect).not.toHaveClass('ant-btn-loading');
    open.mockRestore();
  });

  it('tells a non-admin to ask an admin for the Slack workspace', async () => {
    const user = userEvent.setup();
    isOwnerOrAdmin.mockReturnValue(false);
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [],
    } as never);
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: false } as never);
    await openProjectSlack(user);
    expect(
      await screen.findByText('Ask a workspace admin to connect the Slack workspace.')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Connect Slack workspace/ })
    ).not.toBeInTheDocument();
  });

  it('keeps Slack setup reachable when only GitHub status fails', async () => {
    const user = userEvent.setup();
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({
      done: true,
      body: [],
    } as never);
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: false } as never);
    vi.mocked(githubApiService.getProjectRepositories).mockRejectedValue(new Error('unavailable'));
    render(<IntegrationsSettings projectId="project-1" />);
    await openEntry(user, 'Slack');
    expect(
      await screen.findByRole('button', { name: /Connect Slack workspace/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Some project connection statuses could not be loaded.')
    ).not.toBeInTheDocument();
  });
});
