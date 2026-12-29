import { useState } from 'react';
import {
  useApproveTimesheetMutation,
  useBulkApproveTimesheetsMutation,
  useRejectTimesheetMutation,
  useRemindMembersMutation,
  useReopenTimesheetMutation,
} from '@/api/timesheets/timesheets.api';
import {
  evt_timesheet_approved,
  evt_timesheet_rejected,
  evt_timesheet_reminder_sent,
  evt_timesheet_reopened,
} from '@/shared/worklenz-analytics-events';
import type { IApprovalRefusal, IApproveItem } from '@/types/timesheets/timesheets.types';
import { formatStamp, type Message } from './submit-state';
import { useTimesheetTracking } from './useTimesheetTracking';

export type ApproveTarget = IApproveItem & { name: string };

export interface ShortWeek {
  target: ApproveTarget;
  missingSeconds: number;
  /** Held by a bulk approve. */
  bulk: boolean;
}

/** What to tell the approver after an action: one success line and one line per refusal. */
export interface ActionNotice {
  success: Message | null;
  problems: { name: string; message: Message }[];
}

const message = (key: string, defaultValue: string, values?: Record<string, string>): Message => ({
  key,
  defaultValue,
  values,
});

const ERRORS: Record<string, string> = {
  STALE_VERSION:
    'This week changed while you had it open. The latest version is loaded; check it and try again.',
  TOTALS_CHANGED: 'The hours changed. The new totals are loaded; check them and approve again.',
  INVALID_STATE: 'The status of this week has changed. The latest status is shown now.',
  REJECT_WINDOW_CLOSED: 'This approved week is too old to reject. An Owner or Admin can reopen it.',
  REOPEN_WINDOW_CLOSED: 'This week is too old to reopen. An Owner or Admin can reopen it.',
  NOT_APPROVER: "You can no longer approve this person's timesheet.",
  SELF_APPROVAL: 'You cannot decide your own timesheet.',
  REASON_REQUIRED: 'Give a reason.',
  ALREADY_SENT: 'A reminder was already sent today.',
  NOT_PENDING: 'This week is not waiting to be submitted.',
  TIMESHEET_NOT_FOUND: 'This timesheet no longer exists.',
  WEEK_OUT_OF_RANGE: 'This member can no longer open this week.',
};

/** The wording of one refusal, from the error body or a list reply's item. */
export function describeRefusal(refusal: IApprovalRefusal): Message {
  const { code, status, decidedBy, decidedAt, auto } = refusal;
  if (code === 'ALREADY_DECIDED') {
    const values = { by: decidedBy ?? '', at: decidedAt ? formatStamp(decidedAt) : '' };
    const rejected = status === 'rejected';
    if (auto || !decidedBy) {
      return rejected
        ? message('approvals.errors.decidedRejected', 'Already rejected.')
        : message('approvals.errors.decidedApproved', 'Already approved.');
    }
    return rejected
      ? message('approvals.errors.rejectedBy', 'Already rejected by {{by}} · {{at}}.', values)
      : message('approvals.errors.approvedBy', 'Already approved by {{by}} · {{at}}.', values);
  }
  if (code && ERRORS[code]) return message(`approvals.errors.${code}`, ERRORS[code]);
  return message('approvals.errors.generic', 'Something went wrong. Try again.');
}

const bodyOf = (error: unknown): IApprovalRefusal =>
  (error as { data?: { body?: IApprovalRefusal } } | undefined)?.data?.body ?? {};

const item = ({ name: _name, ...rest }: ApproveTarget): IApproveItem => rest;

const isShort = ({ requiredSeconds, reportedSeconds }: ApproveTarget) =>
  (reportedSeconds ?? 0) < (requiredSeconds ?? 0);

/**
 * The approver actions, shared by the queue and the review drawer. A short week comes back refused and is
 * held in `shortWeeks` until the approver confirms; every other refusal becomes a line in `notice`.
 */
export function useApprovalActions() {
  const [approveOne, approveState] = useApproveTimesheetMutation();
  const [bulk, bulkState] = useBulkApproveTimesheetsMutation();
  const [reject, rejectState] = useRejectTimesheetMutation();
  const [reopen, reopenState] = useReopenTimesheetMutation();
  const [remind, remindState] = useRemindMembersMutation();
  const [notice, setNotice] = useState<ActionNotice | null>(null);
  const [shortWeeks, setShortWeeks] = useState<ShortWeek[]>([]);
  const track = useTimesheetTracking();
  const trackApproved = (target: ApproveTarget, bulk: boolean) =>
    track(evt_timesheet_approved, { bulk, short: isShort(target) });

  const approvedNotice = (count: number) =>
    count === 0
      ? null
      : message('approvals.done.approved', 'Approved: {{total}}.', { total: String(count) });

  const approveMany = async (targets: ApproveTarget[], confirmShort: boolean) => {
    setNotice(null);
    try {
      const { results } = await bulk({
        items: targets.map(item),
        ...(confirmShort && { confirmShort }),
      }).unwrap();
      const byId = new Map(targets.map(target => [target.id, target]));
      const short: ShortWeek[] = [];
      const problems: ActionNotice['problems'] = [];
      for (const result of results) {
        const target = byId.get(result.id);
        if (!target) continue;
        if (result.ok) {
          trackApproved(target, true);
          continue;
        }
        if (result.code === 'SHORT_NEEDS_CONFIRM')
          short.push({ target, missingSeconds: result.missingSeconds ?? 0, bulk: true });
        else problems.push({ name: target.name, message: describeRefusal(result) });
      }
      setShortWeeks(short);
      setNotice({ success: approvedNotice(results.filter(result => result.ok).length), problems });
    } catch (error) {
      setNotice({
        success: null,
        problems: [{ name: '', message: describeRefusal(bodyOf(error)) }],
      });
    }
  };

  /** Runs one action on one week; returns false when it was refused. */
  const single = async (
    name: string,
    run: () => Promise<unknown>,
    success: Message
  ): Promise<boolean> => {
    setNotice(null);
    try {
      await run();
      setNotice({ success, problems: [] });
      return true;
    } catch (error) {
      setNotice({ success: null, problems: [{ name, message: describeRefusal(bodyOf(error)) }] });
      return false;
    }
  };

  return {
    notice,
    clearNotice: () => setNotice(null),
    shortWeeks,
    cancelShort: () => setShortWeeks([]),
    busy:
      approveState.isLoading ||
      bulkState.isLoading ||
      rejectState.isLoading ||
      reopenState.isLoading ||
      remindState.isLoading,

    approve: async (target: ApproveTarget) => {
      setNotice(null);
      try {
        await approveOne(item(target)).unwrap();
        trackApproved(target, false);
        setNotice({
          success: message('approvals.done.approvedOne', "Approved {{name}}'s week.", {
            name: target.name,
          }),
          problems: [],
        });
      } catch (error) {
        const refusal = bodyOf(error);
        if (refusal.code === 'SHORT_NEEDS_CONFIRM')
          setShortWeeks([{ target, missingSeconds: refusal.missingSeconds ?? 0, bulk: false }]);
        else
          setNotice({
            success: null,
            problems: [{ name: target.name, message: describeRefusal(refusal) }],
          });
      }
    },

    approveSelected: (targets: ApproveTarget[]) => approveMany(targets, false),

    /** Resends the held weeks with the confirmation, with the same versions and totals. */
    confirmShort: async () => {
      const targets = shortWeeks.map(week => week.target);
      const fromBulk = shortWeeks.some(week => week.bulk);
      setShortWeeks([]);
      if (targets.length === 1) {
        const [target] = targets;
        const approved = await single(
          target.name,
          () => approveOne({ ...item(target), confirmShort: true }).unwrap(),
          message('approvals.done.approvedOne', "Approved {{name}}'s week.", { name: target.name })
        );
        if (approved) trackApproved(target, fromBulk);
      } else await approveMany(targets, true);
    },

    reject: async (target: { id: string; version: number; name: string }, reason: string) => {
      const done = await single(
        target.name,
        () => reject({ id: target.id, version: target.version, reason }).unwrap(),
        message('approvals.done.rejected', "Rejected {{name}}'s week.", { name: target.name })
      );
      if (done) track(evt_timesheet_rejected);
      return done;
    },

    reopen: async (target: { id: string; version: number; name: string }, reason: string) => {
      const done = await single(
        target.name,
        () => reopen({ id: target.id, version: target.version, reason }).unwrap(),
        message('approvals.done.reopened', "Reopened {{name}}'s week.", { name: target.name })
      );
      if (done) track(evt_timesheet_reopened);
      return done;
    },

    remind: async (week: string, members: { id: string; name: string }[]) => {
      setNotice(null);
      try {
        const { results } = await remind({
          week,
          userIds: members.map(member => member.id),
        }).unwrap();
        const names = new Map(members.map(member => [member.id, member.name]));
        const sent = results.filter(result => result.ok).length;
        for (let i = 0; i < sent; i++) track(evt_timesheet_reminder_sent, { type: 'manual' });
        setNotice({
          success:
            sent === 0
              ? null
              : message('approvals.done.reminded', 'Reminders sent: {{total}}.', {
                  total: String(sent),
                }),
          problems: results
            .filter(result => !result.ok)
            .map(result => ({
              name: names.get(result.userId) ?? '',
              message: describeRefusal(result),
            })),
        });
      } catch (error) {
        setNotice({
          success: null,
          problems: [{ name: '', message: describeRefusal(bodyOf(error)) }],
        });
      }
    },
  };
}

export type ApprovalActions = ReturnType<typeof useApprovalActions>;
