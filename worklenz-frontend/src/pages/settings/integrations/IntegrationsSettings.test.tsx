import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import IntegrationsSettings from './IntegrationsSettings';
import { getAddonSlotItems } from '@/addons/addon-slots';
import { slackApiService } from '@/api/slack/slack.api.service';
import { githubApiService } from '@/api/github/github.api.service';
import { mcpConnectionsApiService } from '@/api/mcp/mcp-connections.api.service';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
const navigate = vi.fn();
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }));
vi.mock('@/api/mcp/mcp-connections.api.service', () => ({ mcpConnectionsApiService: { list: vi.fn() } }));
const getCurrentSession = vi.fn();
const isOwnerOrAdmin = vi.fn();
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession, isOwnerOrAdmin }) }));
vi.mock('@/addons/addon-slots', () => ({ getAddonSlotItems: vi.fn() }));
vi.mock('@/api/slack/slack.api.service', () => ({ slackApiService: { getProjectChannelConfigs: vi.fn(), getStatus: vi.fn() } }));
vi.mock('@/api/github/github.api.service', () => ({ githubApiService: { getProjectRepositories: vi.fn() } }));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => vi.fn() }));
vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: () => true }));
vi.mock('@/lib/project/software-project', () => ({ isSoftwareProjectType: () => true }));
vi.mock('@/components/projects/integrations/SlackProjectQuickAddModal', () => ({
  SlackProjectQuickAddModal: ({ open, projectId }: { open: boolean; projectId: string }) => open ? <div>Slack setup: {projectId}</div> : null,
}));
vi.mock('@/components/settings/integrations/SlackIntegration', () => ({
  SlackIntegration: () => <div>Slack integration</div>,
}));
vi.mock('@/components/github/GithubIntegrationCard', () => ({
  GithubIntegrationCard: () => <div>GitHub integration</div>,
}));

describe('IntegrationsSettings', () => {
  const mockMcp = (payload: Record<string, unknown> = {}) =>
    vi.mocked(mcpConnectionsApiService.list).mockResolvedValue({
      done: true,
      body: { can_use_mcp: true, is_guest: false, my_connections: [], ...payload },
    } as never);

  beforeEach(() => {
    vi.mocked(getAddonSlotItems).mockReturnValue([]);
    getCurrentSession.mockReturnValue({ deployment_mode: 'cloud', business_features_enabled: true });
    isOwnerOrAdmin.mockReturnValue(true);
    navigate.mockClear();
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: true } as never);
    vi.mocked(slackApiService.getProjectChannelConfigs).mockClear();
    mockMcp();
  });

  it('keeps built-in integrations usable without the factory and supports search', async () => {
    render(<IntegrationsSettings />);
    expect(screen.getByText('Slack integration')).toBeInTheDocument();
    expect(screen.getByText('GitHub integration')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search integrations' }), 'unknown');
    expect(screen.getByText('No integrations found.')).toBeInTheDocument();
    expect(screen.queryByText('Slack integration')).not.toBeInTheDocument();
  });

  it('opens AI assistant settings from the catalog', async () => {
    render(<IntegrationsSettings />);
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'AI Assistants (MCP)' }));
    expect(navigate).toHaveBeenCalledWith('/worklenz/settings/ai-assistants');
  });

  it('shows the connection count and filters by the AI assistants category', async () => {
    mockMcp({ my_connections: [{ id: '1' }, { id: '2' }] });
    render(<IntegrationsSettings />);
    await userEvent.click(screen.getByRole('button', { name: 'AI assistants' }));
    expect(await screen.findByText('Your connections: {{total}}')).toBeInTheDocument();
    expect(screen.queryByText('Slack integration')).not.toBeInTheDocument();
  });

  it('offers plans and connection management when the plan does not include MCP', async () => {
    mockMcp({ can_use_mcp: false });
    render(<IntegrationsSettings />);
    await userEvent.click(await screen.findByRole('button', { name: 'View plans' }));
    expect(navigate).toHaveBeenLastCalledWith('/worklenz/admin-center/billing');
    await userEvent.click(screen.getByRole('button', { name: 'Manage connections' }));
    expect(navigate).toHaveBeenLastCalledWith('/worklenz/settings/ai-assistants');
    expect(screen.queryByRole('button', { name: 'AI Assistants (MCP)' })).not.toBeInTheDocument();
  });

  it('keeps the tile usable when the status cannot be loaded', async () => {
    vi.mocked(mcpConnectionsApiService.list).mockRejectedValue(new Error('unavailable'));
    render(<IntegrationsSettings />);
    expect(await screen.findByText('Status unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'AI Assistants (MCP)' })).toBeInTheDocument();
  });

  it('leaves MCP out on self-hosted deployments', () => {
    getCurrentSession.mockReturnValue({ deployment_mode: 'self_hosted' });
    render(<IntegrationsSettings />);
    expect(screen.queryByText('AI Assistants (MCP)')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'AI assistants' })).not.toBeInTheDocument();
  });

  it('filters the built-in cards through category navigation', async () => {
    render(<IntegrationsSettings />);
    await userEvent.click(screen.getByRole('button', { name: 'Communication' }));
    expect(screen.getByText('Slack integration')).toBeInTheDocument();
    expect(screen.queryByText('GitHub integration')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Communication' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('passes search to the factory in the same catalog', async () => {
    const Factory = ({ searchQuery }: { searchQuery: string }) => (
      <div>
        Factory: {searchQuery}
      </div>
    );
    vi.mocked(getAddonSlotItems).mockReturnValue([{ key: 'factory', component: Factory }]);
    render(<IntegrationsSettings />);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search integrations' }), 'jira');
    expect(screen.getByText('Factory: jira')).toBeInTheDocument();
  });

  it('separates project connections from the explore catalog', async () => {
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({ done: true, body: [{ isActive: true }] } as never);
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({ done: true, body: { connected: true, linked: [] } } as never);
    const Factory = ({ projectView }: { projectView: string }) => <div>Factory view: {projectView}</div>;
    vi.mocked(getAddonSlotItems).mockReturnValue([{ key: 'factory', component: Factory }]);
    render(<IntegrationsSettings projectId="project-1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Manage' }));
    expect(screen.getByText('Configured for this project')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add project channel' })).toHaveClass('ant-btn-primary');
    await userEvent.click(screen.getByRole('button', { name: 'Add project channel' }));
    expect(screen.getByText('Slack setup: project-1')).toBeInTheDocument();
    expect(screen.queryByText('GitHub')).not.toBeInTheDocument();
    expect(screen.getByText('Factory view: connected')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Explore integrations'));
    expect(screen.getByText('GitHub')).toBeInTheDocument();
    expect(screen.getByText('Factory view: explore')).toBeInTheDocument();
  });

  it('opens explore card details by click and keyboard', async () => {
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({ done: true, body: [] } as never);
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({ done: true, body: { connected: false, linked: [] } } as never);
    const user = userEvent.setup();
    render(<IntegrationsSettings projectId="project-1" />);
    await user.click(screen.getByText('Explore integrations'));
    expect(screen.queryByRole('button', { name: 'View details' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Slack' }));
    expect(screen.getByRole('button', { name: 'Add project channel' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    const github = screen.getByRole('button', { name: 'GitHub' });
    github.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Manage project repositories' })).toBeInTheDocument();
  });

  it('reports unknown project connection statuses without claiming there are none', async () => {
    vi.mocked(slackApiService.getProjectChannelConfigs).mockRejectedValue(new Error('unavailable'));
    vi.mocked(githubApiService.getProjectRepositories).mockRejectedValue(new Error('unavailable'));
    render(<IntegrationsSettings projectId="project-1" />);
    expect(await screen.findByText('Some project connection statuses could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText(/No integrations are configured/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  const openSlackDetails = async () => {
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({ done: true, body: { connected: false, linked: [] } } as never);
    render(<IntegrationsSettings projectId="project-1" />);
    await userEvent.click(screen.getByText('Explore integrations'));
    await userEvent.click(screen.getByRole('button', { name: 'Slack' }));
  };

  it('locks project Slack setup when the plan does not include it', async () => {
    getCurrentSession.mockReturnValue({ deployment_mode: 'cloud', subscription_type: 'FREE' });
    await openSlackDetails();
    expect(screen.getByText('Slack integration requires a Business plan.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View plans' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add project channel' })).not.toBeInTheDocument();
    expect(slackApiService.getProjectChannelConfigs).not.toHaveBeenCalled();
  });

  it('asks for the Slack workspace before adding a project channel', async () => {
    getCurrentSession.mockReturnValue({ deployment_mode: 'cloud', business_features_enabled: true });
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({ done: true, body: [] } as never);
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: false } as never);
    await openSlackDetails();
    await userEvent.click(await screen.findByRole('button', { name: 'Open integration settings' }));
    expect(navigate).toHaveBeenCalledWith('/worklenz/settings/integrations');
    expect(screen.queryByRole('button', { name: 'Add project channel' })).not.toBeInTheDocument();
  });

  it('tells a non-admin to ask an admin for the Slack workspace', async () => {
    isOwnerOrAdmin.mockReturnValue(false);
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({ done: true, body: [] } as never);
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: false } as never);
    await openSlackDetails();
    expect(await screen.findByText('Ask a workspace admin to connect the Slack workspace.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open integration settings' })).not.toBeInTheDocument();
  });

  it('keeps Slack setup reachable when only GitHub status fails', async () => {
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({ done: true, body: [] } as never);
    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: false } as never);
    vi.mocked(githubApiService.getProjectRepositories).mockRejectedValue(new Error('unavailable'));
    render(<IntegrationsSettings projectId="project-1" />);
    await userEvent.click(screen.getByText('Explore integrations'));
    await userEvent.click(screen.getByRole('button', { name: 'Slack' }));
    expect(await screen.findByRole('button', { name: 'Open integration settings' })).toBeInTheDocument();
  });

  it('does not claim a project has no integrations when a search hides them', async () => {
    getCurrentSession.mockReturnValue({ deployment_mode: 'cloud', business_features_enabled: true });
    vi.mocked(slackApiService.getProjectChannelConfigs).mockResolvedValue({ done: true, body: [{ isActive: true }] } as never);
    vi.mocked(githubApiService.getProjectRepositories).mockResolvedValue({ done: true, body: { connected: false, linked: [] } } as never);
    render(<IntegrationsSettings projectId="project-1" />);
    await screen.findByRole('button', { name: 'Manage' });
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search integrations' }), 'unknown');
    expect(screen.getByText('No integrations found.')).toBeInTheDocument();
  });
});
