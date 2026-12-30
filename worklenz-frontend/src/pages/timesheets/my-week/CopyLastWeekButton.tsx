import { Button, appMessage } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useLazyGetMyWeekQuery } from '@/api/timesheets/timesheets.api';
import type { LocalRow } from '@/features/timesheets/local-rows';

interface CopyLastWeekButtonProps {
  /** The previous week's start from the API window, or null at the edge (the button is then disabled). */
  previousWeek: string | null;
  onCopy: (rows: LocalRow[]) => void;
}

/** Adds last week's task rows to this week, empty. No time is copied. */
export const CopyLastWeekButton = ({ previousWeek, onCopy }: CopyLastWeekButtonProps) => {
  const { t } = useTranslation('timesheets');
  const [load, { isFetching }] = useLazyGetMyWeekQuery();

  const copy = async () => {
    if (!previousWeek) return;
    const result = await load(previousWeek, true);
    if (!result.data) {
      appMessage.error(t('grid.copy.failed', { defaultValue: 'Could not load last week.' }));
      return;
    }
    const rows = result.data.grid.map(row => ({
      taskId: row.taskId,
      taskName: row.taskName,
      projectId: row.projectId,
      projectName: row.projectName,
      projectColor: row.projectColor,
    }));
    if (rows.length === 0) {
      appMessage.info(t('grid.copy.nothing', { defaultValue: 'Last week has no task rows to copy.' }));
      return;
    }
    onCopy(rows);
  };

  return (
    <Button size="small" disabled={!previousWeek} loading={isFetching} onClick={copy}>
      {t('grid.copy.button', { defaultValue: 'Copy rows from last week' })}
    </Button>
  );
};
