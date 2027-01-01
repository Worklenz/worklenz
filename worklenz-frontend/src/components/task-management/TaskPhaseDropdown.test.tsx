import { render, screen } from '@testing-library/react';
import { softColorVars } from '@/utils/soft-color';
import { describe, expect, it, vi } from 'vitest';
import type { Task } from '@/types/task-management.types';

const mocks = vi.hoisted(() => ({
  state: {
    phaseReducer: {
      phaseList: [
        {
          id: 'phase-light',
          name: 'Design',
          color_code: '#70A6F3',
        },
        {
          id: 'phase-dark',
          name: 'Launch',
          color_code: '#154C9B',
        },
      ],
    },
    projectReducer: {
      project: {
        project_type: 'default',
      },
    },
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
}));

vi.mock('@/socket/socketContext', () => ({
  useSocket: () => ({ socket: null, connected: false }),
}));

vi.mock('@/lib/project/software-project', () => ({
  isSoftwareProjectType: () => false,
}));

vi.mock('react-redux', () => ({
  useSelector: (selector: (state: unknown) => unknown) =>
    selector({
      teamMembersReducer: {
        teamMembers: {
          data: [],
          total: 0,
        },
      },
    }),
}));

vi.mock('@/components', () => ({
  Avatar: () => null,
  Checkbox: () => null,
}));

import TaskPhaseDropdown from './task-phase-dropdown';

describe('TaskPhaseDropdown', () => {
  it.each([
    ['phase-light', 'Design', '#70A6F3'],
    ['phase-dark', 'Launch', '#154C9B'],
  ])(
    'tints the pill from the saved color of phase %s',
    (phaseId, phaseName, backgroundColor) => {
      const task = { id: 'task-1', phase: phaseId } as Task;
      render(<TaskPhaseDropdown task={task} projectId="project-1" />);

      expect(screen.getByRole('button', { name: phaseName })).toHaveStyle(
        softColorVars(backgroundColor) as Record<string, string>
      );
    }
  );

  it('uses a neutral tint for the empty phase pill', () => {
    const task = { id: 'task-2' } as Task;
    const { rerender } = render(
      <TaskPhaseDropdown task={task} projectId="project-1" isDarkMode={false} />
    );

    expect(screen.getByRole('button', { name: 'Select' })).toHaveStyle(softColorVars('#9ba2b0') as Record<string, string>);

    rerender(<TaskPhaseDropdown task={task} projectId="project-1" isDarkMode />);

    expect(screen.getByRole('button', { name: 'Select' })).toHaveStyle(softColorVars('#4b5160') as Record<string, string>);
  });
});
