import { DownOutlined, LeftOutlined, RightOutlined, UpOutlined } from '@/shared/icons';
import { Button, Flex, Tooltip } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useAppSelector } from '@/hooks/useAppSelector';

interface TaskDrawerNavigationProps {
  onPrevious: () => void;
  onNext: () => void;
  hasPrevious: boolean;
  hasNext: boolean;
  currentIndex: number;
  totalTasks: number;
}

const TaskDrawerNavigation = ({
  onPrevious,
  onNext,
  hasPrevious,
  hasNext,
  currentIndex,
  totalTasks,
}: TaskDrawerNavigationProps) => {
  const { t } = useTranslation('task-drawer/task-drawer');

  return (
    <Flex gap={4} align="center">
      <Tooltip title={t('taskHeader.previousTask')} placement="bottom">
        <Button
          type="text"
          size="small"
          icon={<UpOutlined />}
          onClick={onPrevious}
          disabled={!hasPrevious}
          style={{
            color: 'var(--wl-text-2)',
            opacity: hasPrevious ? 1 : 0.3,
          }}
        />
      </Tooltip>

      <Tooltip title={t('taskHeader.nextTask')} placement="bottom">
        <Button
          type="text"
          size="small"
          icon={<DownOutlined />}
          onClick={onNext}
          disabled={!hasNext}
          style={{
            color: 'var(--wl-text-2)',
            opacity: hasNext ? 1 : 0.3,
          }}
        />
      </Tooltip>
      <span className="wl-drawer-position">
        {currentIndex + 1} / {totalTasks}
      </span>
    </Flex>
  );
};

export default TaskDrawerNavigation;
