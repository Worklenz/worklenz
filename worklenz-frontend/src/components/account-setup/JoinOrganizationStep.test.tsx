import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { JoinOrganizationStep } from './JoinOrganizationStep';
import { organizationJoinApiService } from '@/api/onboarding/organization-join.api.service';

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: vi.fn() }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; count?: number; name?: string }) =>
      (options?.defaultValue ?? key)
        .replace('{{count}}', String(options?.count ?? ''))
        .replace('{{name}}', options?.name ?? ''),
  }),
}));

vi.mock('@/api/onboarding/organization-join.api.service', () => ({
  organizationJoinApiService: {
    discover: vi.fn(),
    requestToJoin: vi.fn(),
    acceptInvitation: vi.fn(),
  },
}));

const org = {
  organization_id: 'org-1',
  organization_name: 'Acme',
  join_policy: 'REQUEST' as const,
  member_count: 4,
  request_pending: false,
};

describe('JoinOrganizationStep', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders organizations and sends a join request', async () => {
    vi.mocked(organizationJoinApiService.discover).mockResolvedValue({
      done: true,
      body: { email_verified: true, invitations: [], organizations: [org] },
    });
    vi.mocked(organizationJoinApiService.requestToJoin).mockResolvedValue({
      done: true,
      message: 'Request sent. An admin will review it.',
      body: null,
    });
    const onDiscovered = vi.fn();
    render(
      <JoinOrganizationStep
        isActive
        onDiscovered={onDiscovered}
        onJoined={vi.fn()}
        onCreateOwn={vi.fn()}
      />
    );

    expect(await screen.findByText('Acme')).toBeInTheDocument();
    expect(onDiscovered).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Request to join' }));
    await waitFor(() =>
      expect(organizationJoinApiService.requestToJoin).toHaveBeenCalledWith({
        organization_id: 'org-1',
      })
    );
    expect(await screen.findByText('Request pending')).toBeInTheDocument();
  });

  it('stays silent when discovery fails or returns nothing', async () => {
    vi.mocked(organizationJoinApiService.discover).mockRejectedValue(new Error('boom'));
    const onDiscovered = vi.fn();
    const { container } = render(
      <JoinOrganizationStep
        isActive={false}
        onDiscovered={onDiscovered}
        onJoined={vi.fn()}
        onCreateOwn={vi.fn()}
      />
    );
    await waitFor(() => expect(onDiscovered).toHaveBeenCalledWith(false));
    expect(container).toBeEmptyDOMElement();
  });

  describe('with pending invitations', () => {
    const invitations = [
      { team_member_id: 'm-1', team_name: 'Design', team_owner: 'Ann' },
      { team_member_id: 'm-2', team_name: 'Sales', team_owner: 'Bob' },
    ];
    const show = async () => {
      vi.mocked(organizationJoinApiService.discover).mockResolvedValue({
        done: true,
        body: { email_verified: true, invitations, organizations: [] },
      });
      const props = { onDiscovered: vi.fn(), onJoined: vi.fn(), onCreateOwn: vi.fn() };
      render(<JoinOrganizationStep isActive {...props} />);
      await screen.findByText('Design');
      return props;
    };

    it('shows every invitation and accepts none by itself', async () => {
      const { onDiscovered } = await show();
      expect(onDiscovered).toHaveBeenCalledWith(true);
      expect(screen.getByText('Sales')).toBeInTheDocument();
      expect(screen.getByText('Owner: Ann')).toBeInTheDocument();
      expect(screen.queryByText('Your colleagues are already on Worklenz')).toBeNull();
      expect(organizationJoinApiService.acceptInvitation).not.toHaveBeenCalled();
    });

    it('joins only the chosen team', async () => {
      vi.mocked(organizationJoinApiService.acceptInvitation).mockResolvedValue({
        done: true,
        body: { team_id: 't-2' },
      });
      const { onJoined } = await show();
      fireEvent.click(screen.getByRole('button', { name: 'Join Sales' }));
      await waitFor(() => expect(onJoined).toHaveBeenCalledTimes(1));
      expect(vi.mocked(organizationJoinApiService.acceptInvitation).mock.calls).toEqual([
        [{ team_member_id: 'm-2' }],
      ]);
    });

    it('explains a withdrawn invitation and keeps the other choices', async () => {
      vi.mocked(organizationJoinApiService.acceptInvitation).mockResolvedValue({
        done: false,
        body: { code: 'NOT_AVAILABLE' } as never,
      });
      const { onJoined, onCreateOwn } = await show();
      fireEvent.click(screen.getByRole('button', { name: 'Join Design' }));
      expect(
        await screen.findByText('This invitation is no longer available.')
      ).toBeInTheDocument();
      expect(onJoined).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Create a new workspace instead' }));
      expect(onCreateOwn).toHaveBeenCalled();
    });
  });
});
