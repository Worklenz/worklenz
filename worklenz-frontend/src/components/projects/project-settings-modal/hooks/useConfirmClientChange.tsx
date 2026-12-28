import { useTranslation } from 'react-i18next';

import { Modal, Typography } from '@/shared/antd-imports';
import { IProjectViewModel } from '@/types/project/projectViewModel.types';

type ClientFields = Pick<IProjectViewModel, 'client_id' | 'client_name' | 'client_company_name'>;

const normalize = (value?: string | null) => (value ?? '').trim().toLowerCase();

/** A picked client is compared by id; a typed one has no id yet, so it is compared by name. */
export const hasClientChanged = (
  project: ClientFields,
  values: { client_id?: string | null; client_name?: string | null }
): boolean => {
  if (!project.client_id) return false;
  const name = normalize(values.client_name);
  if (!name) return true;
  if (values.client_id) return values.client_id !== project.client_id;
  return name !== normalize(project.client_name) && name !== normalize(project.client_company_name);
};

/**
 * Changing the client turns the project's Client Portal off and stops sharing everything in it. Asks when there is
 * something to lose, which can also be the case while the portal is off.
 * Resolves to true when saving may continue. Render the returned holder inside the settings modal.
 */
export const useConfirmClientChange = () => {
  const { t } = useTranslation('project-drawer');
  const [modal, contextHolder] = Modal.useModal();

  const confirmClientChange = async (
    project: IProjectViewModel | null | undefined,
    values: { client_id?: string | null; client_name?: string | null }
  ): Promise<boolean> => {
    // A project opened from the list may not say whether its portal is on. Ask then too.
    // Turning the portal off keeps what was shared, and changing the client resets that as well.
    const portalOff = project?.client_portal_enabled === false;
    if (!project || (portalOff && !project.client_portal_has_sharing)) return true;
    if (!hasClientChanged(project, values)) return true;

    return modal.confirm({
      title: t('clientChange.title', { defaultValue: "Change this project's client?" }),
      content: (
        <>
          <Typography.Paragraph>
            {portalOff
              ? t('clientChange.resetPortalOff', {
                  defaultValue:
                    'The Client Portal is off for this project, but its sharing settings are still saved. Shared tasks, files and milestones will become Internal Only, and the current client’s users will be removed from the project.',
                })
              : t('clientChange.reset', {
                  defaultValue:
                    'The Client Portal will be turned off for this project, and its shared tasks, files and milestones will become Internal Only. The current client loses access right away.',
                })}
          </Typography.Paragraph>
          <Typography.Paragraph>
            {t('clientChange.next', {
              defaultValue:
                'To share the project with a new client, turn the portal on again and choose what they can see. Changing the client back does not restore what was shared.',
            })}
          </Typography.Paragraph>
        </>
      ),
      okText: t('clientChange.confirm', { defaultValue: 'Change client' }),
      okButtonProps: { danger: true },
      cancelText: t('cancel', { defaultValue: 'Cancel' }),
    });
  };

  return { confirmClientChange, contextHolder };
};
