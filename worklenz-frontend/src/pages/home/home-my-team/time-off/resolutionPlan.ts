import type { AffectedTask, ResolutionAction, TimeOffResolution } from '@/api/schedule/scheduleApi';

/** What the approver picked for each task: the action, and who for a reassign. */
export type Choices = Record<string, { action: ResolutionAction; toMemberId?: string }>;

export type WarningKind = 'becomes_unassigned' | 'over_capacity' | 'not_enough_time' | 'keeps_conflict';

/** Why an action cannot be used for this task, or null when it can. */
export function disabledReason(task: AffectedTask, action: ResolutionAction): string | null {
  return task.disabled_actions.find(item => item.action === action)?.reason ?? null;
}

/**
 * The starting choice for every task the approver can still decide.
 * Approving starts from the server's suggestion (Cover, then Redistribute, then a free member, ...).
 * Resolving an approved leave starts from what was chosen before, when it can still be used.
 */
export function initialChoices(tasks: AffectedTask[], mode: 'approve' | 'resolve'): Choices {
  const choices: Choices = {};
  for (const task of tasks) {
    if (task.locked) continue;

    const previous = task.existing_resolution;
    if (mode === 'resolve' && previous && !disabledReason(task, previous.action)) {
      choices[task.task_id] = { action: previous.action, toMemberId: previous.to_member_id ?? undefined };
      continue;
    }
    choices[task.task_id] = { action: task.suggested.action, toMemberId: task.suggested.to_member_id };
  }
  return choices;
}

/** Picks an action; a reassign starts on the member with the most free time. */
export function chooseAction(task: AffectedTask, choices: Choices, action: ResolutionAction): Choices {
  const toMemberId =
    action === 'reassign' ? choices[task.task_id]?.toMemberId ?? task.free_members[0]?.member_id : undefined;
  return { ...choices, [task.task_id]: { action, toMemberId } };
}

/** The payload for approve/resolve: every decidable task, locked ones left out. */
export function toResolutions(tasks: AffectedTask[], choices: Choices): TimeOffResolution[] {
  return tasks
    .filter(task => !task.locked && choices[task.task_id])
    .map(task => {
      const { action, toMemberId } = choices[task.task_id];
      return action === 'reassign'
        ? { task_id: task.task_id, action, to_member_id: toMemberId }
        : { task_id: task.task_id, action };
    });
}

/** Everything left as it is: "Approve with no task changes". */
export function keepEverything(tasks: AffectedTask[]): Choices {
  return Object.fromEntries(tasks.filter(task => !task.locked).map(task => [task.task_id, { action: 'keep' as const }]));
}

/** Inline warnings for a choice. They never block the approval. */
export function warningKinds(task: AffectedTask, choice: Choices[string] | undefined): WarningKind[] {
  if (!choice) return [];
  const kinds: WarningKind[] = [];
  if (choice.action === 'unassign' && task.assignee_ids.length <= 1) kinds.push('becomes_unassigned');
  if (choice.action === 'redistribute' && task.redistribute && !task.redistribute.fits) kinds.push('over_capacity');
  if (choice.action === 'reassign') {
    const target = task.free_members.find(member => member.member_id === choice.toMemberId);
    if (target && !target.enough) kinds.push('not_enough_time');
  }
  if (choice.action === 'keep' && task.total_needed_hours > 0) kinds.push('keeps_conflict');
  return kinds;
}

/** True when every reassign has a member picked. */
export function isComplete(tasks: AffectedTask[], choices: Choices): boolean {
  return tasks.every(
    task => task.locked || choices[task.task_id]?.action !== 'reassign' || !!choices[task.task_id].toMemberId
  );
}
