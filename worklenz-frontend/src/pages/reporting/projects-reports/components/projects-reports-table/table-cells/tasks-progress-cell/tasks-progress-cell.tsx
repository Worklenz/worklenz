import { useTranslation } from 'react-i18next';
import { TaskSplitBar } from '@/components/reporting/TaskSplitBar';

type TasksProgressCellProps = {
  tasksStat: { todo: number; doing: number; done: number } | null;
};

const TasksProgressCell = ({ tasksStat }: TasksProgressCellProps) => {
  const { t } = useTranslation('reporting-projects');

  if (!tasksStat) return null;
  const totalStat = tasksStat.todo + tasksStat.doing + tasksStat.done;
  if (totalStat === 0) return null;

  const toPercent = (count: number) => Math.floor((count / totalStat) * 100);

  return (
    <TaskSplitBar
      done={{ percent: toPercent(tasksStat.done), label: t('doneText') }}
      doing={{ percent: toPercent(tasksStat.doing), label: t('doingText') }}
      todo={{ percent: toPercent(tasksStat.todo), label: t('todoText') }}
    />
  );
};

export default TasksProgressCell;
