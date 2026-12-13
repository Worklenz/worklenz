import { useTranslation } from 'react-i18next';
import { Alert, Button, Empty } from '@/shared/antd-imports';
import { PortalLoader } from '@/components/client-portal/v2';
import { HUB_NS } from './hub-helpers';

interface SectionStateProps {
  isLoading: boolean;
  isError: boolean;
  isEmpty: boolean;
  errorText: string;
  emptyText: string;
  onRetry: () => void;
  children: React.ReactNode;
}

/** Loading, error with retry and empty states for one panel of the overview. */
export const SectionState = ({
  isLoading,
  isError,
  isEmpty,
  errorText,
  emptyText,
  onRetry,
  children,
}: SectionStateProps) => {
  const { t } = useTranslation(HUB_NS);

  if (isLoading) return <PortalLoader minHeight={96} />;
  if (isError) {
    return (
      <Alert
        type="error"
        showIcon
        message={errorText}
        action={
          <Button size="small" onClick={onRetry}>
            {t('retry', { defaultValue: 'Retry' })}
          </Button>
        }
      />
    );
  }
  if (isEmpty) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />;
  return <>{children}</>;
};
