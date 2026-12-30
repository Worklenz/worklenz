import { useId, useRef, useState } from 'react';
import { Button, EllipsisOutlined, InputNumber, theme } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { cellErrorKey } from '@/features/timesheets/cell-errors';
import { hoursLabel } from '@/components/shared/week-grid/WeekGridCells';
import { parseHours } from '@/features/timesheets/parse-hours';
import type { CellState } from '@/features/timesheets/useCellSaver';

interface GridCellProps {
  /** Names the input for screen readers, for example "Build it, Sat 12 Dec". */
  ariaLabel: string;
  /** The value to show: the API value, or the new value while it is being saved. */
  seconds: number;
  /** How many log entries make up this day. More than one gets a hint. */
  entries: number;
  readOnly: boolean;
  /** Column number, used to move to the cell below with Enter. */
  column: number;
  state?: CellState;
  /** Said on the cell of a day with approved full-day leave. Logging stays allowed. */
  leaveHint?: string;
  onCommit: (seconds: number) => void;
  /** Opens the drawer with this day's entries. */
  onOpenEntries: () => void;
  onEdit: () => void;
  onEnter: () => void;
}

const toHours = (seconds: number): number | null => (seconds === 0 ? null : seconds / 3600);

export const GridCell = ({
  ariaLabel,
  seconds,
  entries,
  readOnly,
  column,
  state,
  leaveHint,
  onCommit,
  onOpenEntries,
  onEdit,
  onEnter,
}: GridCellProps) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  const errorId = useId();
  const hintId = useId();
  const [draft, setDraft] = useState<number | null | undefined>(undefined);
  const [invalid, setInvalid] = useState<'invalid' | 'tooLarge' | null>(null);
  const lastCommitted = useRef<number | null>(null);

  // A refused save puts the API value back, so the typed value must not linger.
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    if (state?.status === 'error') setDraft(undefined);
  }

  const hint =
    entries > 1 ? (
      <Button type="link" size="small" onClick={onOpenEntries} style={{ padding: 0, height: 'auto', fontSize: token.fontSizeSM }}>
        {t('grid.entriesHint', { count: entries, defaultValue: '{{count}} entries' })}
      </Button>
    ) : null;

  const more =
    entries > 0 ? (
      <Button
        className="week-grid-more"
        type="text"
        size="small"
        icon={<EllipsisOutlined aria-hidden />}
        aria-label={t('grid.openEntries', { cell: ariaLabel, defaultValue: 'Entries for {{cell}}' })}
        onClick={onOpenEntries}
        style={{ width: 24, minWidth: 24 }}
      />
    ) : null;

  const leaveText = leaveHint ? (
    <span id={hintId} className="sr-only">
      {leaveHint}
    </span>
  ) : null;

  if (readOnly) {
    return (
      <div className="week-grid-cell text-center" title={leaveHint}>
        {leaveText}
        {seconds > 0 ? hoursLabel(seconds) : <span aria-label={t('grid.noTime', { defaultValue: 'No time' })}>–</span>}
        {more}
        {hint && <div>{hint}</div>}
      </div>
    );
  }

  const commit = (raw: string) => {
    const parsed = parseHours(raw);
    setDraft(undefined);
    if (!parsed.ok) {
      setInvalid(parsed.reason);
      return;
    }
    setInvalid(null);
    if (parsed.seconds === seconds || parsed.seconds === lastCommitted.current) return;
    lastCommitted.current = parsed.seconds;
    onCommit(parsed.seconds);
  };

  const apiError = state?.status === 'error' ? state.error : undefined;
  const errorKey = apiError ? cellErrorKey(apiError.code) : null;
  const errorText = invalid
    ? invalid === 'tooLarge'
      ? t('grid.errors.tooLarge', { defaultValue: 'A day cannot have more than 24 hours.' })
      : t('grid.errors.invalidInput', { defaultValue: 'Enter hours like 2, 1.5 or 1:30.' })
    : apiError
      ? errorKey
        ? t(`grid.errors.${errorKey}`, { defaultValue: apiError.message ?? 'Could not save this cell.' })
        : (apiError.message ?? t('grid.errors.generic', { defaultValue: 'Could not save this cell.' }))
      : null;

  return (
    <div className="week-grid-cell flex flex-col items-center" data-cell-col={column} title={leaveHint}>
      {leaveText}
      <div className="flex items-center">
        <InputNumber
          size="small"
          controls={false}
          min={0}
          max={24}
          step={0.25}
          placeholder="–"
          style={{ width: entries > 0 ? 56 : 64 }}
          // Always an element, so gaining or losing a value never remounts the focused input.
          suffix={<span aria-hidden="true">{(draft !== undefined ? draft : toHours(seconds)) === null ? '' : 'h'}</span>}
          aria-label={ariaLabel}
          aria-invalid={errorText ? true : undefined}
          aria-describedby={[leaveHint && hintId, errorText && errorId].filter(Boolean).join(' ') || undefined}
          status={errorText ? 'error' : undefined}
          value={draft !== undefined ? draft : toHours(seconds)}
          // The 0.25 step would otherwise show every value with two decimals ("3.00").
          formatter={(value, info) => (info.userTyping ? info.input : value === undefined || value === null || String(value) === '' ? '' : String(Number(value)))}
          parser={value => {
            const parsed = parseHours(value);
            return parsed.ok ? parsed.seconds / 3600 : (Number.NaN as unknown as number);
          }}
          onFocus={() => {
            lastCommitted.current = null;
            onEdit();
          }}
          onChange={value => {
            setInvalid(null);
            setDraft(typeof value === 'number' ? value : null);
          }}
          onBlur={event => commit(event.target.value)}
          onPressEnter={event => {
            commit((event.target as HTMLInputElement).value);
            setTimeout(onEnter, 0);
          }}
        />
        {more}
      </div>
      {hint}
      {errorText && (
        <div id={errorId} role="alert" style={{ color: token.colorError, fontSize: token.fontSizeSM, maxWidth: '100%' }}>
          {errorText}
          {apiError?.code === 'CELL_HAS_MULTIPLE_ENTRIES' && (
            <Button type="link" size="small" onClick={onOpenEntries} style={{ padding: 0, height: 'auto' }}>
              {t('grid.editEntries', { defaultValue: 'Edit entries' })}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};
