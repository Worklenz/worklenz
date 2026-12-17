import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import BulkActions from './BulkActions';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/components/settings/bulk-assign-manager-drawer', () => ({
  BulkAssignManagerDrawer: ({ open }: { open: boolean }) =>
    open ? <div>team lead drawer</div> : null,
}));
vi.mock('@/components/settings/bulk-assign-organization-drawer', () => ({
  BulkAssignOrganizationDrawer: ({
    open,
    assignmentType,
  }: {
    open: boolean;
    assignmentType: string;
  }) => (open ? <div>{assignmentType} drawer</div> : null),
}));

describe('BulkActions', () => {
  it('stays hidden without a selection', () => {
    render(<BulkActions selectedMembers={[]} onComplete={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['Assign Team Lead (2)', 'team lead drawer'],
    ['Assign Practice (2)', 'practice drawer'],
    ['Assign Department (2)', 'department drawer'],
  ])('opens the matching drawer from "%s"', (button, drawer) => {
    render(<BulkActions selectedMembers={[{ id: '1' }, { id: '2' }]} onComplete={vi.fn()} />);

    fireEvent.click(screen.getByText(button, { exact: false }));

    expect(screen.getByText(drawer)).toBeTruthy();
    expect(screen.getAllByText(/drawer$/)).toHaveLength(1);
  });
});
