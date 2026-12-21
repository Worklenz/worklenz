import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import TodoList from './todo-list';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useResponsive', () => ({ useResponsive: () => ({ isDesktop: true }) }));
vi.mock('@/api/home-page/home-page.api.service', () => ({
  useGetPersonalTasksQuery: () => ({
    data: {
      body: [{ id: '1', name: 'Write report', done: false, created_at: '2026-01-07T12:00:00Z' }],
    },
    isFetching: false,
    refetch: vi.fn(),
  }),
  useCreatePersonalTaskMutation: () => [vi.fn(), { isLoading: false }],
  useMarkPersonalTaskAsDoneMutation: () => [vi.fn(), { isLoading: false }],
}));

// TodoList has to register dayjs's isoWeek plugin itself: the Planner views that
// also register it are lazy-loaded and may never have been imported.
describe('TodoList', () => {
  it.each(['month', 'year'])('groups tasks by ISO week in the %s view', view => {
    render(<TodoList />);

    fireEvent.click(screen.getByRole('button', { name: `home:todoList.${view}` }));
    // The year view starts with its month panels collapsed.
    if (view === 'year') fireEvent.click(screen.getByText(/January/));

    expect(screen.getByText(/Week 2:/)).toBeInTheDocument();
  });
});
