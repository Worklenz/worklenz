import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Card, Flex, Progress, RightOutlined, Typography, theme } from '@/shared/antd-imports';
import { StatusTag } from '@/components/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import type { ClientProjectV2 } from '@/types/v2';

interface MobileProjectsListProps {
  projects: ClientProjectV2[];
}

/** Compact project list with progress shown below "Needs your decision" on phones. */
export const MobileProjectsList = ({ projects }: MobileProjectsListProps) => {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const navigate = useNavigate();

  return (
    <section aria-label={t('dashboard.yourProjects', { defaultValue: 'Your projects' })}>
      <Flex justify="space-between" align="center" style={{ marginBottom: 10 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          {t('dashboard.yourProjects', { defaultValue: 'Your projects' })}
        </Typography.Title>
      </Flex>

      <Flex vertical gap={10}>
        {projects.map(project => {
          const name = decodeHtmlEntities(project.name);
          const openItems = (project.open_approvals ?? 0) + (project.open_change_requests ?? 0);
          return (
            <Card
              key={project.id}
              size="small"
              styles={{ body: { padding: 0 } }}
              style={{ borderRadius: token.borderRadiusLG, overflow: 'hidden' }}
            >
              <button
                type="button"
                onClick={() => navigate(`/projects/${project.id}`)}
                className="portal-brand-hover"
                style={{
                  width: '100%',
                  padding: '12px 14px',
                  border: 'none',
                  background: 'transparent',
                  color: token.colorText,
                  textAlign: 'start',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <Flex justify="space-between" align="flex-start" gap={8}>
                  <Typography.Text strong style={{ fontSize: 14, lineHeight: 1.35, overflowWrap: 'anywhere', minWidth: 0 }}>
                    {name}
                  </Typography.Text>
                  <Flex align="center" gap={6} style={{ flexShrink: 0 }}>
                    <StatusTag kind="project" status={project.status} />
                    <RightOutlined aria-hidden style={{ fontSize: 11, color: token.colorTextTertiary }} />
                  </Flex>
                </Flex>
                {project.progress !== null && (
                  <Progress
                    percent={project.progress}
                    size="small"
                    strokeColor={project.color ?? undefined}
                    showInfo={false}
                    style={{ margin: 0 }}
                  />
                )}
                <Flex justify="space-between" align="center" gap={8} wrap="wrap">
                  {project.progress !== null && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t('home.percentDone', {
                        percent: project.progress,
                        defaultValue: '{{percent}}% done',
                      })}
                    </Typography.Text>
                  )}
                  {openItems > 0 && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t('home.openItemsCount', {
                        count: openItems,
                        defaultValue: '{{count}} open',
                      })}
                    </Typography.Text>
                  )}
                </Flex>
              </button>
            </Card>
          );
        })}
      </Flex>
    </section>
  );
};
