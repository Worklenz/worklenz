import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { JoinOrganizationStep } from './JoinOrganizationStep';
import { organizationJoinApiService } from '@/api/onboarding/organization-join.api.service';

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: vi.fn() }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; count?: number }) =>
      (options?.defaultValue ?? key).replace('{{count}}', String(options?.count ?? '')),
  }),
}));

vi.mock('@/api/onboarding/organization-join.api.service', () => ({
  organizationJoinApiService: { discover: vi.fn(), requestToJoin: vi.fn() },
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
      body: { email_verified: true, organizations: [org] },
    });
    vi.mocked(organizationJoinApiService.requestToJoin).mockResolvedValue({
      done: true,
      message: 'Request sent. An admin will review it.',
      body: null,
    });
    const onDiscovered = vi.fn();
    render(<JoinOrganizationStep isActive onDiscovered={onDiscovered} onCreateOwn={vi.fn()} />);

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
      <JoinOrganizationStep isActive={false} onDiscovered={onDiscovered} onCreateOwn={vi.fn()} />
    );
    await waitFor(() => expect(onDiscovered).toHaveBeenCalledWith(false));
    expect(container).toBeEmptyDOMElement();
  });
});
