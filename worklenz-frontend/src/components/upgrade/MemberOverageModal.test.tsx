import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemberOverageModal } from './MemberOverageModal';
import type { IMemberOverageResponse } from '@/api/admin-center/billing.api.service';

const {
  mockSelectRetainedMembers,
  mockTrackMixpanelEvent,
  mockOpenUpgradeForCurrentUser,
} = vi.hoisted(() => ({
  mockSelectRetainedMembers: vi.fn(),
  mockTrackMixpanelEvent: vi.fn(),
  mockOpenUpgradeForCurrentUser: vi.fn(),
}));

vi.mock('@/api/admin-center/billing.api.service', () => ({
  billingApiService: {
    selectRetainedMembers: mockSelectRetainedMembers,
  },
}));

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({
    trackMixpanelEvent: mockTrackMixpanelEvent,
  }),
}));

vi.mock('@/hooks/useUpgradeForCurrentUser', () => ({
  useUpgradeForCurrentUser: () => ({
    openUpgradeForCurrentUser: mockOpenUpgradeForCurrentUser,
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) => {
      let text = String(options?.defaultValue ?? _key);
      if (options) {
        for (const [k, v] of Object.entries(options)) {
          if (k !== 'defaultValue') {
            text = text.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
          }
        }
      }
      return text;
    },
  }),
}));

const sampleOverage: IMemberOverageResponse = {
  isOverLimit: true,
  seatLimit: 2,
  activeCount: 4,
  retainedEmails: ['alice@example.com'],
  members: [
    { id: '1', name: 'Owner User', email: 'owner@example.com', is_owner: true },
    { id: '2', name: 'Alice', email: 'alice@example.com', is_admin: false },
    { id: '3', name: 'Bob', email: 'bob@example.com', is_admin: false },
    { id: '4', name: 'Charlie', email: 'charlie@example.com', is_admin: false },
  ],
};

describe('MemberOverageModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelectRetainedMembers.mockResolvedValue({ done: true, body: { retained_emails: [] } });
  });

  it('tracks member_overage_screen_viewed and renders seat summary', () => {
    render(<MemberOverageModal open overage={sampleOverage} onClose={vi.fn()} />);

    expect(screen.getByText('Your plan covers 2 members, you have 4.')).toBeInTheDocument();
    expect(mockTrackMixpanelEvent).toHaveBeenCalledWith('member_overage_screen_viewed', {
      seats: 2,
      count: 4,
    });
  });

  it('allows selecting up to seats non-admin members and saving', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSaved = vi.fn();

    render(
      <MemberOverageModal open overage={sampleOverage} onClose={onClose} onSaved={onSaved} />
    );

    expect(screen.getByLabelText('Alice')).toBeChecked();
    expect(screen.getByLabelText('Bob')).toBeDisabled();
    await user.click(screen.getByLabelText('Alice'));
    await user.click(screen.getByLabelText('Bob'));
    // Owner and Bob occupy the two seats.
    expect(screen.getByLabelText('Charlie')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Save selection' }));

    await waitFor(() => {
      expect(mockSelectRetainedMembers).toHaveBeenCalledWith([
        'bob@example.com',
      ]);
      expect(onSaved).toHaveBeenCalledWith(['bob@example.com']);
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('calls openUpgradeForCurrentUser("member_overage") on Upgrade to Business click', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(<MemberOverageModal open overage={sampleOverage} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Upgrade to Business' }));

    expect(mockOpenUpgradeForCurrentUser).toHaveBeenCalledWith('member_overage');
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps an edited selection when the overage is refreshed while open', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <MemberOverageModal open overage={sampleOverage} onClose={vi.fn()} />
    );
    await user.click(screen.getByLabelText('Alice'));
    await user.click(screen.getByLabelText('Bob'));

    const refreshed = { ...sampleOverage, members: [...sampleOverage.members] };
    rerender(<MemberOverageModal open overage={refreshed} onClose={vi.fn()} />);

    expect(screen.getByLabelText('Bob')).toBeChecked();
    expect(screen.getByLabelText('Alice')).not.toBeChecked();
  });

  it('keeps every pick and blocks saving when the available seats drop', async () => {
    const user = userEvent.setup();
    const roomy = { ...sampleOverage, seatLimit: 3, retainedEmails: [] };
    const { rerender } = render(<MemberOverageModal open overage={roomy} onClose={vi.fn()} />);
    await user.click(screen.getByLabelText('Alice'));
    await user.click(screen.getByLabelText('Bob'));

    rerender(<MemberOverageModal open overage={{ ...roomy, seatLimit: 2 }} onClose={vi.fn()} />);

    expect(screen.getByLabelText('Alice')).toBeChecked();
    expect(screen.getByLabelText('Bob')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save selection' })).toBeDisabled();
    await user.click(screen.getByLabelText('Alice'));
    expect(screen.getByRole('button', { name: 'Save selection' })).toBeEnabled();
  });
});
