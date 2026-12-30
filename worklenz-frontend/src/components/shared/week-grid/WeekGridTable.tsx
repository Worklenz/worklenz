import type { ReactNode } from 'react';
import dayjs from 'dayjs';
import { useWeekGridVars } from './useWeekGridVars';
import './week-grid.css';

export interface WeekGridDay {
  date: string;
  isWorkingDay: boolean;
  isHoliday: boolean;
  holidayName: string | null;
  /** A line under the date, such as approved leave. */
  note?: string;
}

const parse = (date: string) => dayjs(`${date}T00:00:00`);

/** Two lines, "Mon 28" over "Dec", with the holiday name under them. */
export const WeekGridHeaderCell = ({ day }: { day: WeekGridDay }) => {
  const date = parse(day.date);
  const isToday = date.isSame(dayjs(), 'day');
  const classes = [!day.isWorkingDay && 'is-weekend', isToday && 'is-today', day.isHoliday && 'is-holiday'];
  return (
    <th scope="col" className={classes.filter(Boolean).join(' ') || undefined} aria-current={isToday ? 'date' : undefined}>
      <div className="week-grid-weekday">{date.format('ddd D')}</div>
      <div className="week-grid-month">{date.format('MMM')}</div>
      {day.isHoliday && day.holidayName && <div className="week-grid-holiday-name">{day.holidayName}</div>}
      {day.note && <div className="week-grid-day-note">{day.note}</div>}
    </th>
  );
};

interface WeekGridCardProps {
  /** The bar above the grid. Left out where the grid needs none. */
  toolbar?: ReactNode;
  children: ReactNode;
  busy?: boolean;
}

/** The bordered card that holds the toolbar and the table. */
export const WeekGridCard = ({ toolbar, children, busy }: WeekGridCardProps) => (
  <div className="week-grid" style={useWeekGridVars()} aria-busy={busy}>
    {toolbar && <div className="week-grid-toolbar">{toolbar}</div>}
    <div className="week-grid-scroll">{children}</div>
  </div>
);

interface WeekGridTableProps {
  label: string;
  taskTitle: string;
  totalTitle: string;
  days: WeekGridDay[];
  /** The body rows. */
  children: ReactNode;
  /** The total row. */
  footer: ReactNode;
}

export const WeekGridTable = ({ label, taskTitle, totalTitle, days, children, footer }: WeekGridTableProps) => (
  <table className="week-grid-table" aria-label={label}>
    <colgroup>
      <col className="week-grid-col-task" />
      {days.map(day => (
        <col key={day.date} />
      ))}
      <col className="week-grid-col-total" />
    </colgroup>
    <thead>
      <tr>
        <th scope="col" className="week-grid-column-title">
          {taskTitle}
        </th>
        {days.map(day => (
          <WeekGridHeaderCell key={day.date} day={day} />
        ))}
        <th scope="col" className="week-grid-total week-grid-column-title">
          {totalTitle}
        </th>
      </tr>
    </thead>
    <tbody>{children}</tbody>
    <tfoot>{footer}</tfoot>
  </table>
);
