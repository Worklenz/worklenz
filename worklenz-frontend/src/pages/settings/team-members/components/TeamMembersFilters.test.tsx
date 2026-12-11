import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
vi.mock('react-i18next', () => {
  const t = (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key;
  return { useTranslation: () => ({ t }) };
});

describe('TeamMembersFilters', () => {
  beforeEach(() => {
    getDepartments.mockResolvedValue({
      done: true,
      body: { data: [{ id: 'dep-1', name: 'Engineering' }] },
    });
    getPractices.mockResolvedValue({ done: true, body: { data: [] } });
  });

  it('offers "Unassigned" and the loaded departments', async () => {
    const onChange = vi.fn();
    render(<TeamMembersFilters filters={{}} onChange={onChange} />);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Department' }));
    fireEvent.click(await screen.findByTitle('Engineering'));

    expect(onChange).toHaveBeenCalledWith({ department: ['dep-1'] });
    expect(screen.getByTitle('Unassigned')).toBeTruthy();
  });

  it('shows "Clear filters" only when something is filtered', async () => {
    const onChange = vi.fn();
    const { rerender } = render(<TeamMembersFilters filters={{}} onChange={onChange} />);
    // Let the option requests settle before asserting.
    await act(async () => {});
    expect(screen.queryByText('Clear filters')).toBeNull();

    rerender(<TeamMembersFilters filters={{ status: ['active'] }} onChange={onChange} />);
    fireEvent.click(screen.getByText('Clear filters'));

    expect(onChange).toHaveBeenCalledWith({});
  });
});
