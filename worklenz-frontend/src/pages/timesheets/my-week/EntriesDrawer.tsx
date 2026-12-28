import { useId, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  DeleteOutlined,
  Drawer,
  EditOutlined,
  Form,
  Input,
  InputNumber,
  PlusOutlined,
  Popconfirm,
  TimePicker,
  Typography,
  theme,
} from '@/shared/antd-imports';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';
import {
  useCreateEntryMutation,
  useDeleteEntryMutation,
  useUpdateEntryMutation,
} from '@/api/timesheets/timesheets.api';
import { formatHours } from '@/features/timesheets/format-hours';
import type { IEntryInput, ITimesheetLogEntry } from '@/types/timesheets/timesheets.types';

interface EntriesDrawerProps {
  taskId: string;
  taskName: string;
  /** YYYY-MM-DD. */
  date: string;
  entries: ITimesheetLogEntry[];
  /** Why nothing can be changed. Set on a locked or future week. */
  readOnlyReason?: string;
  onClose: () => void;
  /** Called after an entry was added, changed or deleted, and when the API says the week is locked. */
  onChanged: () => void;
}

/** The API's wall-clock time in the member's timezone, without the offset. It is sent back the same way. */
const wallClock = (value: string): Dayjs => dayjs(value.slice(0, 16));
const toWire = (value: Dayjs) => value.format('YYYY-MM-DDTHH:mm');

interface ApiErrorShape {
  data?: { body?: { code?: string }; message?: string };
}

function useErrorText() {
  const { t } = useTranslation('timesheets');
  return (error: unknown, fallback: string): { code?: string; text: string } => {
    const data = (error as ApiErrorShape)?.data;
    const code = data?.body?.code;
    if (code === 'TIMESHEET_LOCKED') {
      return {
        code,
        text: t('grid.errors.locked', {
          defaultValue: 'This week is locked. Refresh to see its status.',
        }),
      };
    }
    return { code, text: data?.message || fallback };
  };
}

interface EntryFormProps {
  taskId: string;
  date: string;
  /** The entry being edited; absent when adding one. */
  entry?: ITimesheetLogEntry;
  onDone: () => void;
  onCancel: () => void;
  onLocked: () => void;
}

const EntryForm = ({ taskId, date, entry, onDone, onCancel, onLocked }: EntryFormProps) => {
  const { t } = useTranslation('timesheets');
  const errorText = useErrorText();
  const id = useId();
  const [createEntry, creating] = useCreateEntryMutation();
  const [updateEntry, updating] = useUpdateEntryMutation();

  const initialStart = entry ? wallClock(entry.start) : dayjs(`${date}T09:00`);
  const initialEnd = entry ? wallClock(entry.end) : initialStart.add(30, 'minute');
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [description, setDescription] = useState(entry?.description ?? '');
  const [failure, setFailure] = useState<string | null>(null);

  const minutes = end.diff(start, 'minute');
  const rangeError =
    minutes <= 0
      ? t('drawer.form.endBeforeStart', { defaultValue: 'The end must be after the start.' })
      : minutes > 24 * 60
        ? t('drawer.form.tooLong', { defaultValue: 'An entry cannot be longer than 24 hours.' })
        : null;

  // Moving the start keeps the duration, so the end follows it.
  const changeStart = (next: Dayjs) => {
    setStart(next);
    setEnd(next.add(Math.max(minutes, 0), 'minute'));
  };
  const onDay = (value: Dayjs, day: Dayjs) =>
    value.year(day.year()).month(day.month()).date(day.date());
  const atTime = (value: Dayjs, time: Dayjs) => value.hour(time.hour()).minute(time.minute());
  const setDuration = (hours: number, mins: number) =>
    setEnd(start.add(hours * 60 + mins, 'minute'));
  const durationHours = Math.floor(Math.max(minutes, 0) / 60);
  const durationMinutes = Math.max(minutes, 0) % 60;

  const submit = async () => {
    if (rangeError) return;
    setFailure(null);
    const time: IEntryInput = { start: toWire(start), end: toWire(end) };
    // An edit sends only what changed, so an untouched time keeps its exact seconds.
    const changes: IEntryInput = {
      ...(start.isSame(initialStart) && end.isSame(initialEnd) ? {} : time),
      ...(description === (entry?.description ?? '') ? {} : { description }),
    };
    try {
      if (!entry) await createEntry({ taskId, description, ...time }).unwrap();
      else if (Object.keys(changes).length > 0)
        await updateEntry({ id: entry.id, ...changes }).unwrap();
      else return onCancel();
      onDone();
    } catch (error) {
      const { code, text } = errorText(
        error,
        t('drawer.form.saveFailed', { defaultValue: 'Could not save this entry.' })
      );
      setFailure(text);
      if (code === 'TIMESHEET_LOCKED') onLocked();
    }
  };

  const pair = (label: string, name: string, children: React.ReactNode) => (
    <Form.Item
      label={label}
      htmlFor={`${id}-${name}`}
      style={{ flex: 1, minWidth: 140, marginBottom: 12 }}
    >
      {children}
    </Form.Item>
  );

  return (
    <Form
      layout="vertical"
      onFinish={submit}
      aria-label={
        entry
          ? t('drawer.form.editTitle', { defaultValue: 'Edit entry' })
          : t('drawer.form.addTitle', { defaultValue: 'New entry' })
      }
    >
      <div className="flex flex-wrap gap-x-3">
        {pair(
          t('drawer.form.startDate', { defaultValue: 'Start date' }),
          'start-date',
          <DatePicker
            id={`${id}-start-date`}
            allowClear={false}
            style={{ width: '100%' }}
            value={start}
            onChange={day => day && changeStart(onDay(start, day))}
          />
        )}
        {pair(
          t('drawer.form.startTime', { defaultValue: 'Start time' }),
          'start-time',
          <TimePicker
            id={`${id}-start-time`}
            format="HH:mm"
            allowClear={false}
            needConfirm={false}
            style={{ width: '100%' }}
            value={start}
            onChange={time => time && changeStart(atTime(start, time))}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-x-3">
        {pair(
          t('drawer.form.endDate', { defaultValue: 'End date' }),
          'end-date',
          <DatePicker
            id={`${id}-end-date`}
            allowClear={false}
            style={{ width: '100%' }}
            status={rangeError ? 'error' : undefined}
            value={end}
            onChange={day => day && setEnd(onDay(end, day))}
          />
        )}
        {pair(
          t('drawer.form.endTime', { defaultValue: 'End time' }),
          'end-time',
          <TimePicker
            id={`${id}-end-time`}
            format="HH:mm"
            allowClear={false}
            needConfirm={false}
            style={{ width: '100%' }}
            status={rangeError ? 'error' : undefined}
            value={end}
            onChange={time => time && setEnd(atTime(end, time))}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-x-3">
        {pair(
          t('drawer.form.hours', { defaultValue: 'Duration (hours)' }),
          'hours',
          <InputNumber
            id={`${id}-hours`}
            min={0}
            max={24}
            precision={0}
            style={{ width: '100%' }}
            value={durationHours}
            onChange={value => setDuration(Number(value ?? 0), durationMinutes)}
          />
        )}
        {pair(
          t('drawer.form.minutes', { defaultValue: 'Duration (minutes)' }),
          'minutes',
          <InputNumber
            id={`${id}-minutes`}
            min={0}
            max={59}
            precision={0}
            style={{ width: '100%' }}
            value={durationMinutes}
            onChange={value => setDuration(durationHours, Number(value ?? 0))}
          />
        )}
      </div>
      {rangeError && (
        <Alert type="error" showIcon message={rangeError} style={{ marginBottom: 12 }} />
      )}
      <Form.Item
        label={t('drawer.form.description', { defaultValue: 'Description' })}
        htmlFor={`${id}-description`}
      >
        <Input.TextArea
          id={`${id}-description`}
          maxLength={500}
          autoSize={{ minRows: 2, maxRows: 4 }}
          value={description}
          onChange={event => setDescription(event.target.value)}
        />
      </Form.Item>
      {failure && <Alert type="error" showIcon message={failure} style={{ marginBottom: 12 }} />}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>{t('common.cancel', { defaultValue: 'Cancel' })}</Button>
        <Button
          type="primary"
          htmlType="submit"
          loading={creating.isLoading || updating.isLoading}
          disabled={Boolean(rangeError)}
        >
          {t('common.save', { defaultValue: 'Save' })}
        </Button>
      </div>
    </Form>
  );
};

/** One task on one day: its entries, with add, edit and delete. Mount it only while it is open. */
export const EntriesDrawer = ({
  taskId,
  taskName,
  date,
  entries,
  readOnlyReason,
  onClose,
  onChanged,
}: EntriesDrawerProps) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  const errorText = useErrorText();
  const [deleteEntry] = useDeleteEntryMutation();
  /** An entry id, 'new', or nothing when the list is showing. */
  const [editing, setEditing] = useState<string | null>(null);
  // Deleted entries go at once; the refetch that confirms it is debounced.
  const [removed, setRemoved] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);

  const readOnly = Boolean(readOnlyReason);
  const shown = entries.filter(entry => !removed.includes(entry.id));
  const edited = shown.find(entry => entry.id === editing);
  const formOpen = !readOnly && (editing === 'new' || Boolean(edited));

  const remove = async (entry: ITimesheetLogEntry) => {
    setFailure(null);
    try {
      await deleteEntry(entry.id).unwrap();
      setRemoved(previous => [...previous, entry.id]);
      onChanged();
    } catch (error) {
      const { code, text } = errorText(
        error,
        t('drawer.deleteFailed', { defaultValue: 'Could not delete this entry.' })
      );
      setFailure(text);
      if (code === 'TIMESHEET_LOCKED') onChanged();
    }
  };

  const timeRange = (entry: ITimesheetLogEntry) => {
    const start = wallClock(entry.start);
    const end = wallClock(entry.end);
    return `${start.format('HH:mm')} – ${end.format(end.isSame(start, 'day') ? 'HH:mm' : 'ddd D MMM HH:mm')}`;
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width={440}
      styles={{ wrapper: { maxWidth: '100vw' } }}
      title={`${taskName} · ${dayjs(`${date}T00:00:00`).format('ddd D MMM')}`}
    >
      <div className="flex flex-col gap-3">
        {readOnly && <Alert type="info" showIcon message={readOnlyReason} />}
        {failure && <Alert type="error" showIcon message={failure} />}
        {formOpen ? (
          <EntryForm
            key={editing}
            taskId={taskId}
            date={date}
            entry={edited}
            onCancel={() => setEditing(null)}
            onDone={() => {
              setEditing(null);
              onChanged();
            }}
            onLocked={onChanged}
          />
        ) : (
          <>
            {shown.length === 0 ? (
              <Typography.Text type="secondary">
                {t('drawer.empty', { defaultValue: 'No entries for this day.' })}
              </Typography.Text>
            ) : (
              <ul
                aria-label={t('drawer.listLabel', { defaultValue: 'Time entries' })}
                style={{ listStyle: 'none', margin: 0, padding: 0 }}
              >
                {shown.map(entry => (
                  <li
                    key={entry.id}
                    className="flex items-start justify-between gap-2"
                    style={{
                      padding: `${token.paddingXS}px 0`,
                      borderBottom: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div>
                        <Typography.Text strong>{timeRange(entry)}</Typography.Text>
                        <Typography.Text type="secondary">
                          {' '}
                          ·{' '}
                          {t('drawer.duration', {
                            hours: formatHours(entry.seconds),
                            defaultValue: '{{hours}} hrs',
                          })}
                        </Typography.Text>
                      </div>
                      {entry.description && (
                        <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {entry.description}
                        </div>
                      )}
                    </div>
                    {!readOnly && (
                      <div className="flex gap-1">
                        <Button
                          type="text"
                          icon={<EditOutlined aria-hidden />}
                          aria-label={t('drawer.edit', {
                            time: timeRange(entry),
                            defaultValue: 'Edit {{time}}',
                          })}
                          onClick={() => {
                            setFailure(null);
                            setEditing(entry.id);
                          }}
                        />
                        <Popconfirm
                          title={t('drawer.deleteConfirm', { defaultValue: 'Delete this entry?' })}
                          okText={t('drawer.delete', { defaultValue: 'Delete' })}
                          cancelText={t('common.cancel', { defaultValue: 'Cancel' })}
                          okButtonProps={{ danger: true }}
                          onConfirm={() => remove(entry)}
                        >
                          <Button
                            type="text"
                            danger
                            icon={<DeleteOutlined aria-hidden />}
                            aria-label={t('drawer.deleteNamed', {
                              time: timeRange(entry),
                              defaultValue: 'Delete {{time}}',
                            })}
                          />
                        </Popconfirm>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!readOnly && (
              <Button
                icon={<PlusOutlined aria-hidden />}
                onClick={() => {
                  setFailure(null);
                  setEditing('new');
                }}
              >
                {t('drawer.add', { defaultValue: 'Add entry' })}
              </Button>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
};
