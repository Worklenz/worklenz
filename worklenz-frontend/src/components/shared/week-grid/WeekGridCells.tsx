import type { ReactNode } from 'react';
import { formatHours } from '@/features/timesheets/format-hours';

/** "8h", as the Planner writes hours. */
export const hoursLabel = (seconds: number): string => `${formatHours(seconds)}h`;

/** A project (or other) heading across the whole grid, with its colour square. */
export const WeekGridGroupRow = ({ columns, color, children }: { columns: number; color: string; children: ReactNode }) => (
  <tr>
    <th scope="colgroup" colSpan={columns}>
      <span className="week-grid-span-label">
        <span aria-hidden="true" className="week-grid-square" style={{ background: color }} />
        <strong>{children}</strong>
      </span>
    </th>
  </tr>
);

/** One day of leave: approved time on the Time off stripe, pending time on the Pending stripe. */
export const WeekGridLeaveCell = ({
  approved,
  pending,
  pendingLabel,
}: {
  approved: number;
  pending: number;
  pendingLabel: string;
}) => (
  <td className={approved > 0 ? 'week-grid-stripe-time-off' : undefined}>
    {approved === 0 && pending === 0 && '–'}
    {approved > 0 && <div>{hoursLabel(approved)}</div>}
    {pending > 0 && (
      <div className="week-grid-pending week-grid-stripe-pending">
        {hoursLabel(pending)} <span>{pendingLabel}</span>
      </div>
    )}
  </td>
);

/** "2h / 8h": what a day has against what it asks for. */
export const WeekGridDayTotal = ({ seconds, required }: { seconds: number; required: number }) => (
  <td>
    <span className="week-grid-figure">
      {hoursLabel(seconds)} / {hoursLabel(required)}
    </span>
  </td>
);

/** "8h / 40h" and the percentage: amber under, green exact, red over. */
export const WeekGridWeekTotal = ({ seconds, required }: { seconds: number; required: number }) => {
  const tone = seconds < required ? 'under' : seconds > required ? 'over' : 'exact';
  const ratio = required > 0 ? (seconds * 100) / required : seconds > 0 ? 100 : 0;
  // Never round onto 100%: a week one minute short or over must not read as exact.
  const percent = tone === 'under' ? Math.floor(ratio) : tone === 'over' ? Math.ceil(ratio) : Math.round(ratio);
  return (
    <td className="week-grid-total">
      <div className={`week-grid-percent is-${tone}`}>{percent}%</div>
      <div className="week-grid-figure">
        {hoursLabel(seconds)} / {hoursLabel(required)}
      </div>
    </td>
  );
};

export type WeekGridSwatch = 'billable' | 'time-off' | 'pending';

export const WeekGridLegend = ({ label, items }: { label: string; items: { swatch: WeekGridSwatch; text: string }[] }) => (
  <ul className="week-grid-legend" aria-label={label}>
    {items.map(item => (
      <li key={item.text}>
        <span aria-hidden="true" className={`week-grid-swatch week-grid-swatch-${item.swatch}`} />
        {item.text}
      </li>
    ))}
  </ul>
);
