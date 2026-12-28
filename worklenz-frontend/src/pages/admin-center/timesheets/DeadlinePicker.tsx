import { Flex, Input, Select } from '@/shared/antd-imports';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { toDayAndTime, weekdayOf } from '@/features/timesheets/deadline';

/** 13 December 2026 is a Sunday. */
export const weekdayName = (weekday: number): string =>
  dayjs('2026-12-13').add(weekday, 'day').format('dddd');

interface DeadlinePickerProps {
  label: string;
  offset: number;
  weekStartDay: number;
  onChange: (day: number, time: string) => void;
}

/** A deadline as a weekday and a time. */
export const DeadlinePicker = ({ label, offset, weekStartDay, onChange }: DeadlinePickerProps) => {
  const { t } = useTranslation('timesheets');
  const { day, time } = toDayAndTime(offset);

  return (
    <Flex gap={8}>
      <Select<number>
        style={{ width: 140 }}
        aria-label={t('settings.deadlineDay', { label, defaultValue: '{{label}}: day' })}
        value={day}
        options={Array.from({ length: 7 }, (_, index) => ({
          value: index,
          label: weekdayName(weekdayOf(index, weekStartDay)),
        }))}
        onChange={next => onChange(next, time)}
      />
      <Input
        type="time"
        style={{ width: 120 }}
        aria-label={t('settings.deadlineTime', { label, defaultValue: '{{label}}: time' })}
        value={time}
        onChange={event => event.target.value && onChange(day, event.target.value)}
      />
    </Flex>
  );
};
