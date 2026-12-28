import { Alert } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import type { ActionNotice } from '@/features/timesheets/useApprovalActions';

/** The result of the last action, in the tab or in the drawer, whichever is in front. */
export const ActionNoticeAlert = ({
  notice,
  onClose,
}: {
  notice: ActionNotice | null;
  onClose: () => void;
}) => {
  const { t } = useTranslation('timesheets');
  if (!notice) return null;
  const say = ({ key, defaultValue, values }: NonNullable<ActionNotice['success']>) =>
    t(key, { defaultValue, ...values });
  const failed = notice.problems.length > 0;
  if (!failed && !notice.success) return null;

  return (
    <Alert
      type={failed ? (notice.success ? 'warning' : 'error') : 'success'}
      showIcon
      closable
      onClose={onClose}
      message={
        notice.success
          ? say(notice.success)
          : t('approvals.errorTitle', { defaultValue: 'Not done' })
      }
      description={
        failed && (
          <ul style={{ margin: 0, paddingInlineStart: 16 }}>
            {notice.problems.map((problem, index) => (
              <li key={index}>
                {problem.name && <strong>{problem.name}: </strong>}
                {say(problem.message)}
              </li>
            ))}
          </ul>
        )
      }
    />
  );
};
