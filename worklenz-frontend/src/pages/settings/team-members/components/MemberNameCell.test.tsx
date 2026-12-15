import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MemberNameCell from './MemberNameCell';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

const member = { id: 'm1', name: 'Sara', email: 'sara@example.com', active: true };

describe('MemberNameCell', () => {
  it('shows the email alone when there is no job title', () => {
    render(<MemberNameCell member={member} canRename onOpen={vi.fn()} onRename={vi.fn()} />);

    expect(screen.getByText('sara@example.com')).toBeTruthy();
    expect(screen.queryByText('(Currently deactivated)')).toBeNull();
  });

  it('flags pending and deactivated members', () => {
    render(
      <MemberNameCell
        member={{ ...member, active: false, pending_invitation: true }}
        canRename={false}
        onOpen={vi.fn()}
        onRename={vi.fn()}
      />
    );

    expect(screen.getByText('(Invitation pending)')).toBeTruthy();
    expect(screen.getByText('(Currently deactivated)')).toBeTruthy();
    expect(screen.queryByLabelText('Rename member')).toBeNull();
  });

  it('renames without also opening the row', () => {
    const onOpen = vi.fn();
    const onRename = vi.fn();
    render(<MemberNameCell member={member} canRename onOpen={onOpen} onRename={onRename} />);

    fireEvent.click(screen.getByLabelText('Rename member'));

    expect(onRename).toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });
});
