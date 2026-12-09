import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Flex, Typography } from 'antd';
import { GithubOutlined, LockOutlined } from '@ant-design/icons';
import { githubApiService, type IGithubProjectRepositories } from '@/api/github/github.api.service';
import {
  GithubIntegrationCard,
  type GithubConnectionState,
} from '@/components/github/GithubIntegrationCard';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { isSoftwareProjectType } from '@/lib/project/software-project';
import {
  fetchProjectData,
  setProjectId as setDrawerProjectId,
} from '@/features/project/project-drawer.slice';
import {
  openProjectSettingsModal,
  setActiveSettingsSection,
} from '@/features/project/project-settings-modal.slice';
import {
  IntegrationDetail,
  useIntegrationCenter,
  useIntegrationSource,
} from '../integration-center-context';
import type { IntegrationCenterEntry, IntegrationSourceProps } from '../integration-center.types';

const GITHUB_ID = 'github';

function useGithubEntryBase(): Pick<
  IntegrationCenterEntry,
  'id' | 'name' | 'description' | 'icon' | 'category' | 'order'
> {
  const { t } = useTranslation('settings/integrations');
  return {
    id: GITHUB_ID,
    name: t('github.title', { defaultValue: 'GitHub' }),
    description: t('github.description', {
      defaultValue: 'Connect GitHub repositories and synchronize development activity.',
    }),
    icon: <GithubOutlined />,
    category: 'issue-tracking',
    order: 10,
  };
}

export function GithubSource({ projectId }: IntegrationSourceProps) {
  return projectId ? <GithubProjectSource projectId={projectId} /> : <GithubTeamSource />;
}

function GithubTeamSource() {
  const { t } = useTranslation('settings/integrations');
  const base = useGithubEntryBase();
  const [state, setState] = useState<GithubConnectionState | null>(null);
  const status = state?.status;

  const entry: IntegrationCenterEntry =
    !state || state.loading
      ? { ...base, status: 'loading' }
      : state.failed || !status
        ? { ...base, status: 'unknown' }
        : !status.configured
          ? {
              ...base,
              status: 'unknown',
              statusText: t('center.notSetUp', {
                defaultValue: 'Not set up for this installation',
              }),
            }
          : status.connected && status.integration
            ? status.integration.status === 'suspended'
              ? { ...base, status: 'attention', summary: status.integration.account_login }
              : { ...base, status: 'connected', summary: status.integration.account_login }
            : { ...base, status: 'available' };
  useIntegrationSource(GITHUB_ID, { entries: [entry] });

  return (
    <IntegrationDetail id={GITHUB_ID}>
      <GithubIntegrationCard onStatusChange={setState} />
    </IntegrationDetail>
  );
}

function GithubProjectSource({ projectId }: { projectId: string }) {
  const { t } = useTranslation('settings/integrations');
  const base = useGithubEntryBase();
  const { close } = useIntegrationCenter();
  const dispatch = useAppDispatch();
  const isSoftwareProject = useAppSelector(state =>
    isSoftwareProjectType(state.projectReducer.project?.project_type)
  );
  const [repositories, setRepositories] = useState<IGithubProjectRepositories | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    setRepositories(null);
    setFailed(false);
    githubApiService
      .getProjectRepositories(projectId)
      .then(response => {
        if (!isCurrent) return;
        if (response.done && response.body) setRepositories(response.body);
        else setFailed(true);
      })
      .catch(() => {
        if (isCurrent) setFailed(true);
      });
    return () => {
      isCurrent = false;
    };
  }, [projectId, attempt]);

  const linked = repositories?.linked ?? [];
  const entry: IntegrationCenterEntry = failed
    ? { ...base, status: 'unknown' }
    : !repositories
      ? { ...base, status: 'loading' }
      : repositories.connected && linked.length > 0
        ? {
            ...base,
            status: 'connected',
            summary: t('center.repositoryCount', {
              defaultValue: '{{count}} repositories linked',
              count: linked.length,
            }),
          }
        : repositories.connected
          ? { ...base, status: 'team' }
          : { ...base, status: 'available' };
  useIntegrationSource(GITHUB_ID, { entries: [entry] });

  const openRepositorySettings = () => {
    close();
    dispatch(setActiveSettingsSection('integrations'));
    dispatch(setDrawerProjectId(projectId));
    void dispatch(fetchProjectData(projectId)).finally(() => dispatch(openProjectSettingsModal()));
  };

  return (
    <IntegrationDetail id={GITHUB_ID}>
      <Flex vertical gap={16} align="flex-start">
        {failed && (
          <Alert
            type="warning"
            showIcon
            style={{ alignSelf: 'stretch' }}
            message={t('center.projectStatusError', {
              defaultValue: 'Some project connection statuses could not be loaded.',
            })}
            action={
              <Button size="small" onClick={() => setAttempt(value => value + 1)}>
                {t('center.retry', { defaultValue: 'Retry' })}
              </Button>
            }
          />
        )}
        {linked.length > 0 && (
          <div style={{ alignSelf: 'stretch' }}>
            <Typography.Text strong>
              {t('center.linkedRepositories', { defaultValue: 'Linked repositories' })}
            </Typography.Text>
            <ul className="mb-0 mt-2 flex list-none flex-col gap-1 p-0">
              {linked.map(repository => (
                <li key={repository.id}>
                  <Typography.Text>{repository.full_name}</Typography.Text>{' '}
                  {repository.is_private && (
                    <LockOutlined
                      aria-label={t('center.privateRepository', { defaultValue: 'Private' })}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        <Typography.Text type="secondary">
          {t('center.githubTeamScope', {
            defaultValue: 'The GitHub account connection is shared by the team.',
          })}
        </Typography.Text>
        {isSoftwareProject ? (
          <Button type="primary" onClick={openRepositorySettings}>
            {t('center.manageRepositories', { defaultValue: 'Manage project repositories' })}
          </Button>
        ) : (
          <Typography.Text type="secondary">
            {t('center.githubSoftwareOnly', { defaultValue: 'Available for software projects' })}
          </Typography.Text>
        )}
      </Flex>
    </IntegrationDetail>
  );
}
