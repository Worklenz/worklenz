import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { slackApiService } from '@/api/slack/slack.api.service';
import { Modal } from '@/shared/antd-imports';
import { SlackIntegration, type SlackConnectionState } from './SlackIntegration';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({}) }) }));
vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: vi.fn() }),
}));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => true }));
vi.mock('@/api/slack/slack.api.service', () => ({
  slackApiService: {
    getStatus: vi.fn(),
    getAllChannelConfigs: vi.fn(),
    getAvailableChannels: vi.fn(),
    disconnect: vi.fn(),
  },
}));
// Captures the refresh that runs after the Slack workspace is connected.
let onWorkspaceConnected: () => Promise<void> = async () => {};
vi.mock('./slack/useSlackWorkspaceConnect', () => ({
  useSlackWorkspaceConnect: (_messageApi: unknown, onConnected: () => Promise<void>) => {
    onWorkspaceConnected = onConnected;
    return { connect: vi.fn(), connecting: false };
  },
}));
vi.mock('./slack', () => ({
  SlackConnectedCard: ({ onDisconnect }: { onDisconnect: () => void }) => (
    <div>
      Connected card
      <button onClick={onDisconnect}>Disconnect</button>
    </div>
  ),
  SlackDisconnectedCard: () => <div>Disconnected card</div>,
  SlackManageModal: () => null,
  SlackChannelFormModal: () => null,
}));

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('SlackIntegration status', () => {
  beforeEach(() => {
    vi.mocked(slackApiService.getStatus).mockReset();
    vi.mocked(slackApiService.getAllChannelConfigs).mockResolvedValue([]);
    vi.mocked(slackApiService.getAvailableChannels).mockResolvedValue([]);
  });

  it('reports a failed status check as unknown and recovers on retry', async () => {
    const user = userEvent.setup();
    const states: SlackConnectionState[] = [];
    vi.mocked(slackApiService.getStatus).mockRejectedValueOnce(new Error('unavailable'));
    render(<SlackIntegration onStatusChange={state => states.push(state)} />);

    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByText('Disconnected card')).not.toBeInTheDocument();
    expect(states.at(-1)).toMatchObject({ statusFailed: true });

    vi.mocked(slackApiService.getStatus).mockResolvedValue({ connected: false } as never);
    await user.click(retry);
    expect(await screen.findByText('Disconnected card')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(states.at(-1)).toMatchObject({ connected: false, statusFailed: false });
  });

  it('keeps the retry available when a check fails while connected', async () => {
    vi.mocked(slackApiService.getStatus).mockResolvedValueOnce({ connected: true } as never);
    render(<SlackIntegration />);
    expect(await screen.findByText('Connected card')).toBeInTheDocument();

    vi.mocked(slackApiService.getStatus).mockRejectedValueOnce(new Error('unavailable'));
    await act(() => onWorkspaceConnected());
    expect(screen.getByText('Connected card')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('ignores an earlier status check that finishes after a newer one', async () => {
    const initial = deferred<never>();
    vi.mocked(slackApiService.getStatus).mockReturnValueOnce(initial.promise);
    render(<SlackIntegration />);

    // The workspace is connected while the initial check is still pending.
    vi.mocked(slackApiService.getStatus).mockResolvedValueOnce({ connected: true } as never);
    await act(() => onWorkspaceConnected());
    expect(screen.getByText('Connected card')).toBeInTheDocument();

    await act(async () => initial.reject(new Error('unavailable')));
    expect(screen.getByText('Connected card')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('ignores a status check that finishes after a disconnect', async () => {
    const user = userEvent.setup();
    vi.mocked(slackApiService.getStatus).mockResolvedValueOnce({ connected: true } as never);
    vi.mocked(slackApiService.disconnect).mockResolvedValue(undefined as never);
    const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(config => {
      void config.onOk?.();
      return { destroy: vi.fn(), update: vi.fn() } as never;
    });
    render(<SlackIntegration />);
    expect(await screen.findByText('Connected card')).toBeInTheDocument();

    // A refresh is still pending when the workspace is disconnected.
    const pending = deferred<never>();
    vi.mocked(slackApiService.getStatus).mockReturnValueOnce(pending.promise);
    let refresh!: Promise<void>;
    act(() => {
      refresh = onWorkspaceConnected();
    });
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('Disconnected card')).toBeInTheDocument();

    await act(async () => {
      pending.resolve({ connected: true } as never);
      await refresh;
    });
    expect(screen.getByText('Disconnected card')).toBeInTheDocument();
    expect(screen.queryByText('Connected card')).not.toBeInTheDocument();
    confirm.mockRestore();
  });
});
