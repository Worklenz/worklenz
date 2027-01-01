/**
 * A phase's span on the Roadmap follows its tasks: it starts with the earliest task start and ends with
 * the latest task end (subtasks included), so it moves as soon as a task is moved or resized.
 *
 * A phase with no dated task falls back to the dates saved on the phase itself (set in the phase
 * details), when it has both; otherwise it has no span and no band.
 */
export interface DatedWork {
  start_date: string | Date | null;
  end_date: string | Date | null;
  subtasks?: Array<{ start_date: string | Date | null; end_date: string | Date | null }>;
}

export interface PhaseDates {
  start: Date | null;
  end: Date | null;
}

const toDate = (value: string | Date | null | undefined): Date | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const derivePhaseDates = (
  tasks: DatedWork[],
  own: { start_date?: string | null; end_date?: string | null }
): PhaseDates => {
  let start: Date | null = null;
  let end: Date | null = null;

  const take = (taskStart: string | Date | null, taskEnd: string | Date | null) => {
    const from = toDate(taskStart);
    const to = toDate(taskEnd);
    if (!from || !to) return; // A bar needs both dates.
    if (!start || from < start) start = from;
    if (!end || to > end) end = to;
  };

  for (const task of tasks) {
    take(task.start_date, task.end_date);
    for (const subtask of task.subtasks ?? []) take(subtask.start_date, subtask.end_date);
  }

  if (start && end) return { start, end };

  const ownStart = toDate(own.start_date);
  const ownEnd = toDate(own.end_date);
  return ownStart && ownEnd ? { start: ownStart, end: ownEnd } : { start: null, end: null };
};
