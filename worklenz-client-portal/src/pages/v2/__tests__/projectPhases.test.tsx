import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/store/api-v2', () => ({ useGetThreadsQuery: () => ({ data: [] }), useGetMeQuery: () => ({ data: undefined }) }));
vi.mock('@/hooks/useFormatters', () => ({ useFormatters: () => ({ date: () => '—' }) }));
vi.mock('@/hooks/useResponsive', () => ({ useResponsive: () => ({ isMobile: false }) }));

import { OverviewTab } from '../project/OverviewTab';
import type { ClientProjectV2 } from '@/types/v2';

const show = (phase: string | null, phases?: string[]) => {
  const project = {
    id: 'p1', name: 'Website', status: 'on_track', phase, phases, progress: 40, start_date: null, expected_completion: null,
    primary_contact: null, summary: '', latest_update: null, shared_counts: { milestones: 0, tasks: 0, files: 0 }, allow_uploads: false,
  } as ClientProjectV2;
  const { container } = render(<MemoryRouter><OverviewTab project={project} /></MemoryRouter>);
  return {
    steps: Array.from(container.querySelectorAll('.ant-steps-item-title')).map(step => step.textContent),
    current: container.querySelector('.ant-steps-item-process .ant-steps-item-title')?.textContent,
    isVertical: container.querySelector('.ant-steps-vertical') !== null,
  };
};

describe('the phases of a project', () => {
  it("shows the project's own phases and where it is", () => {
    expect(show('Build', ['Kickoff', 'Build', 'Test &amp; launch'])).toEqual({
      steps: ['Kickoff', 'Build', 'Test & launch'], current: 'Build', isVertical: false,
    });
  });

  it('puts many phases below each other', () => {
    expect(show('B', ['A', 'B', 'C', 'D', 'E', 'F']).isVertical).toBe(true);
  });

  it.each([
    ['staff do not share the phases', 'Design', []],
    ['an older backend sends none', 'Design', undefined],
    ['the current phase was renamed or removed', 'Old name', ['Design', 'Build']],
  ])('shows no steps when %s, but still names the current phase', (_when, phase, phases) => {
    expect(show(phase, phases).steps).toEqual([]);
    expect(screen.getByText(phase)).toBeInTheDocument();
  });
});
