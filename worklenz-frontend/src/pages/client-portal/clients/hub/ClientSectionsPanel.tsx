import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Card, Flex, Select, Typography, message, theme } from '@/shared/antd-imports';
import {
  useGetClientSectionsQuery,
  useSaveClientSectionsMutation,
} from '@/api/client-portal/portal-access-api';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import type { ClientSection } from '@/types/client-portal/v2';
import { portalPaths } from '../../portal-paths';
import { HUB_NS } from './hub-helpers';
import { SectionState } from './SectionState';

type Choice = 'default' | 'show' | 'hide';

const CHOICE_VALUE: Record<Choice, boolean | null> = { default: null, show: true, hide: false };

const toChoice = (own: boolean | null): Choice => (own === null ? 'default' : own ? 'show' : 'hide');

interface ClientSectionsPanelProps {
  organizationId: string;
}

/**
 * Which parts of the portal this client gets: the workspace's setting, or one of its own. Only an Owner or Admin
 * changes it; an account owner sees the result.
 */
export const ClientSectionsPanel = ({ organizationId }: ClientSectionsPanelProps) => {
  const { t } = useTranslation(HUB_NS);
  const { token } = theme.useToken();
  const isAdmin = useIsPortalAdmin();
  const query = useGetClientSectionsQuery(organizationId);
  const [save, { isLoading: isSaving }] = useSaveClientSectionsMutation();
  const settings = query.currentData?.body;
  const title = t('sections.title', { defaultValue: 'What this client sees' });

  const rows: { section: ClientSection; label: string }[] = [
    { section: 'progress', label: t('sections.progress', { defaultValue: 'Progress and milestones' }) },
    { section: 'tasks', label: t('sections.tasks', { defaultValue: 'Tasks' }) },
    { section: 'files', label: t('sections.files', { defaultValue: 'Files' }) },
    { section: 'invoices', label: t('sections.invoices', { defaultValue: 'Invoices' }) },
  ];

  const shown = t('sections.shown', { defaultValue: 'Shown' });
  const hidden = t('sections.hidden', { defaultValue: 'Hidden' });

  const change = async (section: ClientSection, label: string, choice: Choice) => {
    try {
      await save({ organizationId, body: { [section]: CHOICE_VALUE[choice] } }).unwrap();
      message.success(t('sections.saved', { section: label, defaultValue: '{{section}}: saved for this client.' }));
    } catch (error) {
      message.error(
        getPortalErrorMessage(
          error,
          t('sections.saveFailed', { defaultValue: 'What this client sees could not be changed.' })
        )
      );
    }
  };

  return (
    <section aria-label={title}>
      <Card size="small" title={title}>
        <SectionState
          isLoading={query.isLoading || (query.isFetching && !settings)}
          isError={query.isError}
          isEmpty={!settings}
          errorText={t('sections.loadFailed', { defaultValue: 'What this client sees could not be loaded.' })}
          emptyText={t('sections.loadFailed', { defaultValue: 'What this client sees could not be loaded.' })}
          onRetry={() => query.refetch()}
        >
          {settings && (
            <Flex vertical gap={10}>
              <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                {t('sections.help', {
                  defaultValue:
                    'Inside a shown part, the client still sees only the items marked Client Visible. Files you sent in a message or an approval always open.',
                })}
              </Typography.Text>
              {rows.map(({ section, label }) => {
                const own = settings.overrides[section];
                const isDefaultShown = settings.workspace[section];
                return (
                  <Flex key={section} align="center" justify="space-between" gap={8} wrap="wrap">
                    <span style={{ fontSize: 13 }}>{label}</span>
                    {isAdmin ? (
                      <Select<Choice>
                        size="small"
                        aria-label={label}
                        style={{ minWidth: 190 }}
                        disabled={isSaving}
                        value={toChoice(own)}
                        onChange={choice => void change(section, label, choice)}
                        options={[
                          {
                            value: 'default',
                            label: isDefaultShown
                              ? t('sections.defaultShown', { defaultValue: 'Workspace default (shown)' })
                              : t('sections.defaultHidden', { defaultValue: 'Workspace default (hidden)' }),
                          },
                          { value: 'show', label: t('sections.show', { defaultValue: 'Show' }) },
                          { value: 'hide', label: t('sections.hide', { defaultValue: 'Hide' }) },
                        ]}
                      />
                    ) : (
                      <span style={{ fontSize: 13, color: token.colorTextSecondary }}>
                        {(own ?? isDefaultShown) ? shown : hidden}
                      </span>
                    )}
                  </Flex>
                );
              })}
              {isAdmin ? (
                <Link to={`${portalPaths.settings}?section=sharing`}>
                  {t('sections.editDefaults', { defaultValue: 'Change the workspace defaults' })}
                </Link>
              ) : (
                <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                  {t('sections.readOnly', { defaultValue: 'Only an Owner or Admin can change this.' })}
                </Typography.Text>
              )}
            </Flex>
          )}
        </SectionState>
      </Card>
    </section>
  );
};
