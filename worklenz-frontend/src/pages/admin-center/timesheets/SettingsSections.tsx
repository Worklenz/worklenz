import type { ReactNode } from 'react';
import { Card, Flex, InputNumber, Select, Switch, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { toApprovalOffset, toDayAndTime, toOffset } from '@/features/timesheets/deadline';
import type {
  ITimesheetSettings,
  ITimesheetSettingsReply,
} from '@/types/timesheets/timesheets.types';
import { DeadlinePicker, weekdayName } from './DeadlinePicker';

type SwitchName = {
  [K in keyof ITimesheetSettings]: ITimesheetSettings[K] extends boolean ? K : never;
}[keyof ITimesheetSettings];

type NumberName = 'backWeeks' | 'forwardWeeks' | 'maxOptionalApprovers';

/** Label and one-line description of each switch. */
const SWITCHES: Record<SwitchName, [string, string]> = {
  enabled: ['Timesheet approvals', 'Turns on My Timesheet for all members except guests.'],
  countTimeOff: [
    'Count time off as reported time',
    'Approved leave from the time-off calendar fills required hours.',
  ],
  strictSubmit: [
    'Strict submit',
    'Members can submit only exactly the required hours, never fewer.',
  ],
  emailEnabled: ['Email notifications', 'The global switch for all timesheet emails.'],
  autoRemindMembers: [
    'Remind members',
    'After the submission deadline, to members who have not submitted.',
  ],
  autoRemindApprovers: [
    'Remind approvers',
    'After the approval deadline, one digest per approver.',
  ],
  emailOnApprove: [
    'Email members when a week is approved',
    'When off, an approval is announced in the app only.',
  ],
  reportsApprovedOnly: [
    'Reports count approved time only',
    'Unapproved weeks older than the back window drop out.',
  ],
  lockApproved: ['Lock entries once approved', 'Only a reopen makes them editable again.'],
};

const NUMBERS: Record<NumberName, { label: string; help: string; max: number }> = {
  backWeeks: {
    label: 'Weeks members can go back',
    help: 'They can still submit missed weeks.',
    max: 12,
  },
  forwardWeeks: { label: 'Weeks members can go forward', help: 'To plan leave.', max: 12 },
  maxOptionalApprovers: {
    label: 'Max optional approvers per member',
    help: 'Lowering it keeps the approvers already added.',
    max: 10,
  },
};

const Row = ({
  id,
  label,
  help,
  children,
}: {
  id: string;
  label: string;
  help?: ReactNode;
  children: ReactNode;
}) => (
  <Flex justify="space-between" align="center" gap={16} wrap="wrap" className="py-2">
    <div>
      <label htmlFor={id}>{label}</label>
      {help && (
        <Typography.Paragraph id={`${id}-help`} type="secondary" style={{ margin: 0 }}>
          {help}
        </Typography.Paragraph>
      )}
    </div>
    {children}
  </Flex>
);

const Section = ({
  title,
  help,
  children,
}: {
  title: string;
  help: string;
  children: ReactNode;
}) => (
  <Card>
    <Typography.Title level={5} style={{ margin: 0 }}>
      {title}
    </Typography.Title>
    <Typography.Text type="secondary">{help}</Typography.Text>
    {children}
  </Card>
);

interface SettingsSectionsProps {
  reply: ITimesheetSettingsReply;
  draft: ITimesheetSettings;
  onChange: (change: Partial<ITimesheetSettings>) => void;
}

export const SettingsSections = ({ reply, draft, onChange }: SettingsSectionsProps) => {
  const { t } = useTranslation('timesheets');

  const toggle = (name: SwitchName) => {
    const id = `ts-${name}`;
    const [label, help] = SWITCHES[name];
    return (
      <Row
        id={id}
        label={t(`settings.fields.${name}.label`, { defaultValue: label })}
        help={t(`settings.fields.${name}.help`, { defaultValue: help })}
      >
        <Switch
          id={id}
          aria-describedby={`${id}-help`}
          checked={draft[name]}
          onChange={checked => onChange({ [name]: checked })}
        />
      </Row>
    );
  };

  const number = (name: NumberName) => {
    const id = `ts-${name}`;
    const { label, help, max } = NUMBERS[name];
    return (
      <Row
        id={id}
        label={t(`settings.fields.${name}.label`, { defaultValue: label })}
        help={t(`settings.fields.${name}.help`, { defaultValue: help })}
      >
        <InputNumber
          id={id}
          min={0}
          max={max}
          precision={0}
          value={draft[name]}
          onChange={value => value !== null && onChange({ [name]: value })}
        />
      </Row>
    );
  };

  const submissionLabel = t('settings.fields.submitDeadline.label', {
    defaultValue: 'Submission deadline',
  });
  const approvalLabel = t('settings.fields.approvalDeadline.label', {
    defaultValue: 'Approval deadline',
  });
  const approval = toDayAndTime(draft.approvalDeadlineOffsetMin);

  return (
    <>
      <Section
        title={t('settings.sections.week', { defaultValue: 'Week and hours' })}
        help={t('settings.sections.weekHelp', { defaultValue: 'How required time is worked out.' })}
      >
        {toggle('enabled')}
        <Row
          id="ts-weekStartDay"
          label={t('settings.fields.weekStartDay.label', { defaultValue: 'Week starts on' })}
          help={
            reply.weekStartLocked
              ? t('settings.fields.weekStartDay.locked', {
                  defaultValue:
                    'Locked: timesheets already exist, and their weeks cannot be redrawn.',
                })
              : t('settings.fields.weekStartDay.help', {
                  defaultValue: 'It can change only until the first timesheet exists.',
                })
          }
        >
          <Select<number>
            id="ts-weekStartDay"
            aria-describedby="ts-weekStartDay-help"
            style={{ width: 160 }}
            disabled={reply.weekStartLocked}
            value={draft.weekStartDay}
            options={Array.from({ length: 7 }, (_, day) => ({
              value: day,
              label: weekdayName(day),
            }))}
            onChange={weekStartDay => onChange({ weekStartDay })}
          />
        </Row>
        <Row
          id="ts-weeklyHours"
          label={t('settings.fields.weeklyHours.label', { defaultValue: 'Weekly hours target' })}
          help={t('settings.fields.weeklyHours.help', {
            defaultValue:
              'Empty: hours per day times working days. Holidays on working days remove one day.',
          })}
        >
          <InputNumber
            id="ts-weeklyHours"
            aria-describedby="ts-weeklyHours-help"
            min={0.5}
            max={168}
            value={draft.weeklyHours}
            placeholder={String(reply.computedWeeklyHours)}
            onChange={weeklyHours => onChange({ weeklyHours })}
          />
        </Row>
        {toggle('countTimeOff')}
        {toggle('strictSubmit')}
      </Section>

      <Section
        title={t('settings.sections.deadlines', { defaultValue: 'Deadlines and windows' })}
        help={t('settings.sections.deadlinesHelp', {
          defaultValue: 'When weeks are due and how far people can move.',
        })}
      >
        <Row
          id="ts-submitDeadline"
          label={submissionLabel}
          help={t('settings.fields.submitDeadline.help', {
            defaultValue:
              "On the week's last day or in the six days after it, in the member's time.",
          })}
        >
          <DeadlinePicker
            label={submissionLabel}
            offset={draft.submitDeadlineOffsetMin}
            weekStartDay={draft.weekStartDay}
            onChange={(day, time) => {
              const submit = toOffset(day, time);
              onChange({
                submitDeadlineOffsetMin: submit,
                approvalDeadlineOffsetMin: toApprovalOffset(approval.day, approval.time, submit),
              });
            }}
          />
        </Row>
        <Row
          id="ts-approvalDeadline"
          label={approvalLabel}
          help={t('settings.fields.approvalDeadline.help', {
            defaultValue: 'The first such day and time at or after the submission deadline.',
          })}
        >
          <DeadlinePicker
            label={approvalLabel}
            offset={draft.approvalDeadlineOffsetMin}
            weekStartDay={draft.weekStartDay}
            onChange={(day, time) =>
              onChange({
                approvalDeadlineOffsetMin: toApprovalOffset(
                  day,
                  time,
                  draft.submitDeadlineOffsetMin
                ),
              })
            }
          />
        </Row>
        {number('backWeeks')}
        {number('forwardWeeks')}
        {number('maxOptionalApprovers')}
      </Section>

      <Section
        title={t('settings.sections.notifications', { defaultValue: 'Notifications' })}
        help={t('settings.sections.notificationsHelp', {
          defaultValue: 'In-app notices always appear.',
        })}
      >
        {toggle('emailEnabled')}
        {toggle('autoRemindMembers')}
        {toggle('autoRemindApprovers')}
        {toggle('emailOnApprove')}
      </Section>

      <Section
        title={t('settings.sections.reporting', { defaultValue: 'Reporting' })}
        help={t('settings.sections.reportingHelp', {
          defaultValue: 'Make reports trustworthy for finance and utilization.',
        })}
      >
        {toggle('reportsApprovedOnly')}
        {toggle('lockApproved')}
        <Flex justify="space-between" gap={16} wrap="wrap" className="py-2">
          <div>
            {t('settings.fields.fallback.label', { defaultValue: 'Fallback approver' })}
            <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
              {t('settings.fields.fallback.help', {
                defaultValue: 'For people with no Team Lead.',
              })}
            </Typography.Paragraph>
          </div>
          <Typography.Text>
            {t('settings.fields.fallback.value', { defaultValue: 'Owners and admins' })}
          </Typography.Text>
        </Flex>
      </Section>
    </>
  );
};
