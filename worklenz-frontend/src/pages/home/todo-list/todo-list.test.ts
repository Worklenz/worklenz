import dayjs from 'dayjs';
import { expect, it } from 'vitest';

it('registers ISO weeks itself, without the Planner or calendar having loaded', async () => {
  await import('./todo-list');
  expect(dayjs('2026-12-31').isoWeekYear()).toBe(2026);
});
