import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import TeamLeadCell from './TeamLeadCell';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

const assigned = { role_name: 'Member', reports_to_member_id: 'l1', current_team_lead_name: 'Bea' };

describe('TeamLeadCell', () => {
  it('shows a dash for leadership roles', () => {
    render(<TeamLeadCell member={{ role_name: 'Admin' }} canRemove onRemove={vi.fn()} />);
    expect(screen.getByText('-')).toBeTruthy();
  });

  it('shows unassigned members', () => {
    render(<TeamLeadCell member={{ role_name: 'Member' }} canRemove onRemove={vi.fn()} />);
    expect(screen.getByText('Unassigned')).toBeTruthy();
  });

  it('lets a privileged viewer remove the team lead', () => {
    const onRemove = vi.fn();
    render(<TeamLeadCell member={assigned} canRemove onRemove={onRemove} />);

    fireEvent.click(screen.getByRole('button'));

    expect(onRemove).toHaveBeenCalled();
  });

  it('hides the remove button otherwise', () => {
    render(<TeamLeadCell member={assigned} canRemove={false} onRemove={vi.fn()} />);

    expect(screen.getByText('Bea')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
