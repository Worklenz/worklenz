import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ITeamMemberListFilters } from '@/types/teamMembers/team-member-list-filters.types';
import TeamMembersFilters from './TeamMembersFilters';

const { getDepartments, getPractices } = vi.hoisted(() => ({
  getDepartments: vi.fn(),
  getPractices: vi.fn(),
}));

vi.mock('@/api/settings/departments/departments.api.service', () => ({
  departmentsApiService: { getDepartments },
}));
vi.mock('@/api/settings/practices/practices.api.service', () => ({
  practicesApiService: { getPractices },
}));
vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: () => 'light' }));
vi.mock('react-i18next', () => {
  const t = (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key;
  return { useTranslation: () => ({ t }) };
});

const openPanel = async (filters: ITeamMemberListFilters = {}) => {
  const onApply = vi.fn();
  render(<TeamMembersFilters filters={filters} onApply={onApply} />);
  // Let the option requests settle.
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: /Filter/ }));
  await screen.findByRole('button', { name: 'Apply' });
  return onApply;
};

const selectDepartment = async () => {
  fireEvent.click(screen.getByRole('button', { name: /Department/ }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Engineering' }));
};

describe('TeamMembersFilters', () => {
  beforeEach(() => {
    getDepartments.mockResolvedValue({
      done: true,
      body: { data: [{ id: 'dep-1', name: 'Engineering' }] },
    });
    getPractices.mockResolvedValue({ done: true, body: { data: [] } });
  });

  it('applies selections only when Apply is clicked', async () => {
    const onApply = await openPanel();

    await selectDepartment();
    expect(screen.getByRole('checkbox', { name: 'Unassigned' })).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onApply).toHaveBeenCalledWith({ department: ['dep-1'] });
  });

  it('clears the applied filters at once', async () => {
    const onApply = await openPanel({ status: ['active'] });

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));

    expect(onApply).toHaveBeenCalledWith({});
  });

  it.each([
    ['rejects', () => getPractices.mockRejectedValue(new Error('offline'))],
    ['is not done', () => getPractices.mockResolvedValue({ done: false })],
  ])('keeps the departments and shows an error when practices %s', async (_, fail) => {
    fail();
    await openPanel();

    expect(screen.getByRole('alert').textContent).toBe('Could not load the options');
    await selectDepartment();
  });

  it('disables Clear when nothing is selected', async () => {
    await openPanel();

    expect(screen.getByRole('button', { name: 'Clear' }).hasAttribute('disabled')).toBe(true);
  });

  it('shows how many filters are active on the button', async () => {
    render(
      <TeamMembersFilters
        filters={{ department: ['dep-1', 'unassigned'], status: ['active'] }}
        onApply={vi.fn()}
      />
    );
    await act(async () => {});

    expect(screen.getByRole('button', { name: /Filter/ }).textContent).toContain('2');
  });
});
