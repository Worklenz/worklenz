import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { ApiOutlined, Button, Tooltip, message } from '@/shared/antd-imports';
import { ProjectIntegrationCenterModal } from './ProjectIntegrationCenterModal';

interface ProjectIntegrationsButtonProps {
  projectId: string;
  projectName?: string;
  className?: string;
  /** Lets the header hide the text on narrow screens, like its other buttons. */
  labelClassName?: string;
}

/** Query parameters an integration sign-in adds when it returns to the project. */
const RETURN_PARAMS = ['integrations', 'connected', 'error'];

export const ProjectIntegrationsButton = memo(
  ({ projectId, projectName, className, labelClassName }: ProjectIntegrationsButtonProps) => {
    const { t } = useTranslation('project-integrations');
    const [searchParams, setSearchParams] = useSearchParams();
    const [messageApi, contextHolder] = message.useMessage();
    const [isOpen, setIsOpen] = useState(false);
    const [initialSelectedId, setInitialSelectedId] = useState<string>();
    const label = t('buttonLabel', { defaultValue: 'Integrations' });
    const handledReturnRef = useRef<string | null>(null);

    // Reopen the Integration Center after a provider sign-in sends the browser back here.
    useEffect(() => {
      if (searchParams.get('integrations') !== 'open') return;
      // Handle each return once, even if this effect runs again before the URL is cleaned.
      const returnKey = searchParams.toString();
      if (handledReturnRef.current === returnKey) return;
      handledReturnRef.current = returnKey;
      const connected = searchParams.get('connected');
      const error = searchParams.get('error');
      setInitialSelectedId(connected ?? undefined);
      setIsOpen(true);
      if (connected) {
        messageApi.success(t('oauth.connected', { defaultValue: 'Integration connected' }));
      } else if (error === 'access_denied') {
        messageApi.info(t('oauth.cancelled', { defaultValue: 'Connection cancelled' }));
      } else if (error) {
        messageApi.error(
          t('oauth.failed', { defaultValue: 'The connection could not be completed. Try again.' })
        );
      }
      const next = new URLSearchParams(searchParams);
      RETURN_PARAMS.forEach(param => next.delete(param));
      setSearchParams(next, { replace: true });
    }, [searchParams, setSearchParams, messageApi, t]);

    return (
      <>
        {contextHolder}
        <Tooltip title={t('tooltip', { defaultValue: 'Manage project integrations' })}>
          <Button
            className={className}
            shape="round"
            icon={<ApiOutlined aria-hidden="true" />}
            // Keeps the name when the visible text is hidden on small screens.
            aria-label={label}
            aria-haspopup="dialog"
            onClick={() => {
              setInitialSelectedId(undefined);
              setIsOpen(true);
            }}
          >
            <span className={labelClassName}>{label}</span>
          </Button>
        </Tooltip>
        <ProjectIntegrationCenterModal
          open={isOpen}
          projectId={projectId}
          projectName={projectName}
          initialSelectedId={initialSelectedId}
          onClose={() => setIsOpen(false)}
        />
      </>
    );
  }
);

ProjectIntegrationsButton.displayName = 'ProjectIntegrationsButton';
