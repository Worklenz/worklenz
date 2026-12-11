import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MemberActionsMenu from './MemberActionsMenu';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

const allowed = { canManage: true, canEdit: true, canDeactivateOrDelete: true };

const openMenu = (permissions = allowed) => {
  const handlers = {
    onEdit: vi.fn(),
    onManageTimeOff: vi.fn(),
    onToggleStatus: vi.fn(),
    onDelete: vi.fn(),
  };
  render(<MemberActionsMenu member={{ active: true }} permissions={permissions} {...handlers} />);
  fireEvent.click(screen.getByLabelText('Member actions'));
  return handlers;
};

describe('MemberActionsMenu', () => {
  it('opens the editor and time off', async () => {
    const handlers = openMenu();

    fireEvent.click(await screen.findByText('Edit member'));
    expect(handlers.onEdit).toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Member actions'));
    fireEvent.click(await screen.findByText('Manage Time Off'));
    expect(handlers.onManageTimeOff).toHaveBeenCalled();
  });

  it('asks for confirmation before deleting', async () => {
    const handlers = openMenu();

    fireEvent.click(await screen.findByText('Delete member'));
    expect(handlers.onDelete).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByText('Yes, proceed'));

    expect(handlers.onDelete).toHaveBeenCalled();
  });

  it('disables actions the viewer may not take', async () => {
    openMenu({ canManage: false, canEdit: false, canDeactivateOrDelete: false });

    const item = (text: string) => screen.getByText(text).closest('[role="menuitem"]');
    await screen.findByText('Edit member');

    ['Edit member', 'Deactivate member', 'Delete member'].forEach(text =>
      expect(item(text)?.getAttribute('aria-disabled')).toBe('true')
    );
    expect(item('Manage Time Off')?.getAttribute('aria-disabled')).not.toBe('true');
  });
});
