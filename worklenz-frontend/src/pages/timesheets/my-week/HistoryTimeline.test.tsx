import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../public/locales/en/timesheets.json';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      key.split('.').reduce<any>((node, part) => node?.[part], en) ?? options?.defaultValue ?? key,
  }),
}));

import { HistoryTimeline } from './HistoryTimeline';
import type { ITimesheetEvent } from '@/types/timesheets/timesheets.types';

const event = (overrides: Partial<ITimesheetEvent>): ITimesheetEvent => ({
  id: 'e',
  action: 'reminded',
  actorId: null,
  actorName: null,
  comment: null,
  at: '2026-03-09T01:00:00Z',
  ...overrides,
});

afterEach(cleanup);

describe('HistoryTimeline reminders', () => {
  it.each([
    [{ auto: true, recipient: 'member' as const }, 'Reminder sent (submission deadline passed)'],
    [{ auto: true, recipient: 'approvers' as const }, 'Approvers reminded (approval deadline passed)'],
    [{}, 'Reminder sent'],
  ])('labels %o', (overrides, label) => {
    render(<HistoryTimeline events={[event(overrides)]} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
