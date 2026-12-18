import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Avatar,
  Button,
  Divider,
  Flex,
  Input,
  Tag,
  Typography,
  theme,
  CheckCircleOutlined,
  CheckSquareOutlined,
  FolderOutlined,
  LinkOutlined,
  MoreOutlined,
  PlusOutlined,
  SearchOutlined,
  ShareAltOutlined,
  StarFilled,
  StarOutlined,
} from '@/shared/antd-imports';
import { FileTextOutlined } from '@ant-design/icons';

const { useToken } = theme;
const { Title, Paragraph, Text } = Typography;

interface SidebarPageItem {
  key: string;
  titleKey: string;
  defaultTitle: string;
  active?: boolean;
  nested?: boolean;
  starred?: boolean;
}

const FAVORITE_PAGES: SidebarPageItem[] = [
  { key: 'fav-1', titleKey: 'q3Roadmap', defaultTitle: 'Q3 Product Roadmap & Specs', starred: true },
  { key: 'fav-2', titleKey: 'onboardingGuide', defaultTitle: 'Engineering Onboarding Guide', starred: true },
];

const SIDEBAR_GROUPS: { groupKey: string; defaultGroup: string; color: string; pages: SidebarPageItem[] }[] = [
  {
    groupKey: 'teamWikiGroup',
    defaultGroup: 'Team Wiki',
    color: '#1890ff',
    pages: [
      { key: 'tw-1', titleKey: 'q3Roadmap', defaultTitle: 'Q3 Product Roadmap & Specs', active: true },
      { key: 'tw-2', titleKey: 'sprintRituals', defaultTitle: 'Sprint Planning & Rituals', nested: true },
      { key: 'tw-3', titleKey: 'onboardingGuide', defaultTitle: 'Engineering Onboarding Guide' },
    ],
  },
  {
    groupKey: 'nimbusGroup',
    defaultGroup: 'Nimbus Retail',
    color: '#52c41a',
    pages: [
      { key: 'nr-1', titleKey: 'architectureSpec', defaultTitle: 'Checkout API Architecture' },
      { key: 'nr-2', titleKey: 'releaseChecklist', defaultTitle: 'Release Readiness Checklist', nested: true },
      { key: 'nr-3', titleKey: 'clientMeetingNotes', defaultTitle: 'Client Kickoff Notes' },
    ],
  },
  {
    groupKey: 'beaconGroup',
    defaultGroup: 'Beacon Logistics',
    color: '#722ed1',
    pages: [
      { key: 'bl-1', titleKey: 'designSystem', defaultTitle: 'Design System Guidelines' },
      { key: 'bl-2', titleKey: 'qaPlaybook', defaultTitle: 'QA Regression Playbook' },
    ],
  },
];

const MILESTONES = [
  {
    key: 'm1',
    titleKey: 'milestone1',
    defaultTitle: 'Finalize API contract & webhook payload schema',
    statusKey: 'statusDone',
    defaultStatus: 'Done',
    color: 'green',
  },
  {
    key: 'm2',
    titleKey: 'milestone2',
    defaultTitle: 'Implement collaborative rich-text editor & mentions',
    statusKey: 'statusInProgress',
    defaultStatus: 'In Progress',
    color: 'blue',
  },
  {
    key: 'm3',
    titleKey: 'milestone3',
    defaultTitle: 'Roll out public read-only doc sharing links',
    statusKey: 'statusPlanned',
    defaultStatus: 'Planned',
    color: 'default',
  },
];

const LINKED_TASKS = [
  { key: 't1', code: 'ENG-142', titleKey: 'linkedTask1', defaultTitle: 'Add nested sub-page drag & drop ordering', assignee: 'ML' },
  { key: 't2', code: 'ENG-158', titleKey: 'linkedTask2', defaultTitle: 'Support task @mentions inside doc blocks', assignee: 'DR' },
];

/**
 * Non-interactive blurred preview of the Team Docs workspace used inside
 * FeatureUpgradePreview when the workspace does not have `project_docs` access.
 */
const DocsPreviewMockup: React.FC = () => {
  const { token } = useToken();
  const { t } = useTranslation('upgrade-preview');
  const td = (key: string, defaultValue: string) => t(`docsMockup.${key}`, { defaultValue });

  return (
    <Flex
      // Decorative preview: keep every control out of the keyboard focus order.
      ref={node => {
        node?.setAttribute('inert', '');
      }}
      style={{
        height: '100%',
        minHeight: 520,
        background: token.colorBgContainer,
        color: token.colorText,
      }}
    >
      {/* Left sidebar */}
      <Flex
        vertical
        gap={12}
        style={{
          width: 260,
          flexShrink: 0,
          padding: 16,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgLayout,
        }}
      >
        <Flex gap={8} align="center">
          <Input
            size="small"
            prefix={<SearchOutlined />}
            placeholder={td('searchPlaceholder', 'Search pages...')}
          />
          <Button type="primary" size="small" icon={<PlusOutlined />} />
        </Flex>

        <div>
          <Text
            type="secondary"
            style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, textTransform: 'uppercase' }}
          >
            {td('favoritesLabel', 'Favorites')}
          </Text>
          <Flex vertical gap={4} style={{ marginTop: 6 }}>
            {FAVORITE_PAGES.map(item => (
              <Flex
                key={item.key}
                align="center"
                gap={8}
                style={{ padding: '5px 8px', borderRadius: token.borderRadius }}
              >
                <StarFilled style={{ color: '#faad14', fontSize: 12, flexShrink: 0 }} />
                <Text ellipsis style={{ fontSize: 13 }}>
                  {td(item.titleKey, item.defaultTitle)}
                </Text>
              </Flex>
            ))}
          </Flex>
        </div>

        <Divider style={{ margin: '4px 0' }} />

        <Flex vertical gap={12}>
          {SIDEBAR_GROUPS.map(group => (
            <div key={group.groupKey}>
              <Flex align="center" gap={6} style={{ padding: '2px 4px', marginBottom: 4 }}>
                <FolderOutlined style={{ color: group.color, fontSize: 12 }} />
                <Text type="secondary" style={{ fontSize: 12, fontWeight: 600 }}>
                  {td(group.groupKey, group.defaultGroup)}
                </Text>
              </Flex>
              <Flex vertical gap={2}>
                {group.pages.map(page => (
                  <Flex
                    key={page.key}
                    align="center"
                    gap={8}
                    style={{
                      padding: '6px 8px',
                      paddingLeft: page.nested ? 24 : 8,
                      borderRadius: token.borderRadius,
                      background: page.active ? token.colorPrimaryBg : 'transparent',
                    }}
                  >
                    <FileTextOutlined
                      style={{
                        fontSize: 13,
                        color: page.active ? token.colorPrimary : token.colorTextSecondary,
                        flexShrink: 0,
                      }}
                    />
                    <Text
                      ellipsis
                      style={{
                        fontSize: 13,
                        fontWeight: page.active ? 600 : 400,
                        color: page.active ? token.colorPrimary : token.colorText,
                      }}
                    >
                      {td(page.titleKey, page.defaultTitle)}
                    </Text>
                  </Flex>
                ))}
              </Flex>
            </div>
          ))}
        </Flex>
      </Flex>

      {/* Right editor pane */}
      <Flex vertical flex={1} style={{ minWidth: 0, padding: '16px 32px' }}>
        {/* Top toolbar */}
        <Flex justify="space-between" align="center" style={{ marginBottom: 24 }}>
          <Flex align="center" gap={8}>
            <Tag color="blue" style={{ margin: 0 }}>
              {td('teamWikiGroup', 'Team Wiki')}
            </Tag>
            <Text type="secondary" style={{ fontSize: 12 }}>
              / {td('q3Roadmap', 'Q3 Product Roadmap & Specs')}
            </Text>
          </Flex>
          <Flex align="center" gap={8}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {td('savedLabel', 'Saved')}
            </Text>
            <Button size="small" icon={<StarOutlined />} />
            <Button size="small" icon={<ShareAltOutlined />}>
              {td('shareButton', 'Share')}
            </Button>
            <Button size="small" icon={<MoreOutlined />} />
          </Flex>
        </Flex>

        {/* Document body */}
        <div style={{ maxWidth: 720, width: '100%', margin: '0 auto' }}>
          <Title level={2} style={{ marginBottom: 4 }}>
            {td('q3Roadmap', 'Q3 Product Roadmap & Specs')}
          </Title>
          <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 24 }}>
            {td('updatedMeta', 'Updated by Maya Lin · 2 hours ago')}
          </Text>

          <Title level={4} style={{ marginBottom: 8 }}>
            {td('overviewHeading', 'Overview')}
          </Title>
          <Paragraph type="secondary" style={{ marginBottom: 20, lineHeight: 1.7 }}>
            {td(
              'overviewBody',
              'Centralize product specifications, architecture decisions, and sprint notes alongside your active Worklenz projects so every teammate stays aligned.'
            )}
          </Paragraph>

          <Title level={4} style={{ marginBottom: 12 }}>
            {td('milestonesHeading', 'Key Milestones')}
          </Title>
          <Flex vertical gap={10} style={{ marginBottom: 24 }}>
            {MILESTONES.map(m => (
              <Flex
                key={m.key}
                align="center"
                justify="space-between"
                gap={12}
                style={{
                  padding: '8px 12px',
                  borderRadius: token.borderRadius,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <Flex align="center" gap={8}>
                  <CheckCircleOutlined style={{ color: token.colorTextSecondary }} />
                  <Text>{td(m.titleKey, m.defaultTitle)}</Text>
                </Flex>
                <Tag color={m.color} style={{ margin: 0 }}>
                  {td(m.statusKey, m.defaultStatus)}
                </Tag>
              </Flex>
            ))}
          </Flex>

          <Title level={4} style={{ marginBottom: 12 }}>
            {td('linkedTasksHeading', 'Linked Tasks')}
          </Title>
          <Flex vertical gap={8}>
            {LINKED_TASKS.map(task => (
              <Flex
                key={task.key}
                align="center"
                justify="space-between"
                style={{
                  padding: '8px 12px',
                  borderRadius: token.borderRadius,
                  background: token.colorFillAlter,
                }}
              >
                <Flex align="center" gap={8}>
                  <CheckSquareOutlined style={{ color: token.colorPrimary }} />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {task.code}
                  </Text>
                  <Text>{td(task.titleKey, task.defaultTitle)}</Text>
                </Flex>
                <Flex align="center" gap={6}>
                  <LinkOutlined style={{ color: token.colorTextSecondary, fontSize: 12 }} />
                  <Avatar size={22}>{task.assignee}</Avatar>
                </Flex>
              </Flex>
            ))}
          </Flex>
        </div>
      </Flex>
    </Flex>
  );
};

export default DocsPreviewMockup;
