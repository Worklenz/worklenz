import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Segmented, message } from '@/shared/antd-imports';
import { useSetPortalProjectPortalMutation } from '@/api/client-portal/portal-projects-api';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import { ConfirmEffectModal } from '@/components/client-portal/v2';
import type { PortalProject } from '@/types/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { HUB_NS } from './hub-helpers';

type ClientAccess = 'hidden' | 'view';

interface ProjectAccessControlProps {
  project: Pick<PortalProject, 'id' | 'name' | 'portal_enabled' | 'active_client_users'>;
  onChanged?: (isVisible: boolean) => void;
}

/** What the client gets of one project: nothing, or a view in their portal. Hiding asks first. */
export const ProjectAccessControl = ({ project, onChanged }: ProjectAccessControlProps) => {
  const { t } = useTranslation(HUB_NS);
  const [isConfirming, setIsConfirming] = useState(false);
  const [setPortal, { isLoading }] = useSetPortalProjectPortalMutation();
  const name = decodeHtmlEntities(project.name);

  const apply = async (enabled: boolean) => {
    try {
      await setPortal({ projectId: project.id, enabled }).unwrap();
      onChanged?.(enabled);
      message.success(
        enabled
          ? t('access.shown', {
              name,
              defaultValue: '{{name}} is now visible in the client portal.',
            })
          : t('access.hiddenDone', {
              name,
              defaultValue: '{{name}} is now hidden from the client portal.',
            })
      );
    } catch (error) {
      message.error(
        getPortalErrorMessage(
          error,
          t('access.failed', { defaultValue: 'Client access could not be changed.' })
        )
      );
    } finally {
      setIsConfirming(false);
    }
  };

  return (
    <>
      <div
        role="group"
        aria-label={t('access.label', { name, defaultValue: 'Client access to {{name}}' })}
      >
        <Segmented<ClientAccess>
          size="small"
          disabled={isLoading}
          value={project.portal_enabled ? 'view' : 'hidden'}
          options={[
            { value: 'hidden', label: t('access.hidden', { defaultValue: 'Hidden' }) },
            { value: 'view', label: t('access.view', { defaultValue: 'View' }) },
          ]}
          onChange={value => (value === 'view' ? void apply(true) : setIsConfirming(true))}
        />
      </div>
      <ConfirmEffectModal
        open={isConfirming}
        danger
        title={t('access.confirmTitle', { name, defaultValue: 'Hide {{name}} from the client?' })}
        confirmLabel={t('access.confirm', { defaultValue: 'Hide project' })}
        loading={isLoading}
        onClose={() => setIsConfirming(false)}
        onConfirm={() => void apply(false)}
      >
        {t('access.confirmBody', {
          count: project.active_client_users,
          defaultValue:
            'It disappears from the portal right away. Active client users who lose access: {{count}}. Nothing is deleted, and you can show it again at any time.',
        })}
      </ConfirmEffectModal>
    </>
  );
};
