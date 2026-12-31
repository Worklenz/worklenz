import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LeaveCellMarkers, PendingLeaveBadge, useLeaveMarkers } from '../leaveMarkers';

const state = vi.hoisted(() => ({ isApprover: true, skipped: [] as boolean[] }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, o: Record<string, unknown> = {}) => String(o.defaultValue ?? _k).replace('{{count}}', String(o.count ?? '')),
  }),
}));
vi.mock('@/hooks/useTimeOffRole', () => ({ useTimeOffRole: () => ({ isApprover: state.isApprover }) }));
vi.mock('@/api/schedule/scheduleApi', () => ({
  useFetchTimeOffQuery: (_a: unknown, o: { skip: boolean }) => {
    state.skipped.push(o.skip);
    return {
      data: o.skip ? undefined : { body: [{ team_member_id: 'm1', start_date: '2026-03-02', end_date: '2026-03-03', status: 'pending' }] },
    };
  },
  useFetchTimeOffPendingCountQuery: () => ({ data: { body: { count: 2 } } }),
  useFetchTimeOffConflictsQuery: (_a: unknown, o: { skip: boolean }) => ({
    data: o.skip ? undefined : { body: [{ team_member_id: 'm2', start_date: '2026-03-02', end_date: '2026-03-02' }] },
  }),
}));

const Probe = () => {
  const m = useLeaveMarkers('2026-03-02', '2026-03-06');
  return <div>{`${m.isPending('m1', '2026-03-03')}|${m.isPending('m1', '2026-03-04')}|${m.hasConflict('m2', '2026-03-02')}|${m.pendingCount}`}</div>;
};

describe('leave markers', () => {
  it('marks pending days and conflicts for approvers', () => {
    state.isApprover = true;
    render(<Probe />);
    expect(screen.getByText('true|false|true|2')).toBeInTheDocument();
  });

  it('shows nothing to anyone else (queries skipped)', () => {
    state.isApprover = false;
    render(<Probe />);
    expect(screen.getByText('false|false|false|2')).toBeInTheDocument();
    expect(state.skipped.at(-1)).toBe(true);
  });

  it('renders the badge, hides it at zero, and labels cells', () => {
    const { rerender } = render(<MemoryRouter><PendingLeaveBadge count={3} /></MemoryRouter>);
    expect(screen.getByTestId('pending-leave-badge')).toHaveTextContent('3 pending');
    rerender(<MemoryRouter><PendingLeaveBadge count={0} /></MemoryRouter>);
    expect(screen.queryByTestId('pending-leave-badge')).toBeNull();
    rerender(<LeaveCellMarkers pending conflict />);
    expect(screen.getByTestId('pending-leave-marker')).toBeInTheDocument();
    expect(screen.getByTestId('leave-conflict-marker')).toHaveTextContent('Conflict');
  });
});
