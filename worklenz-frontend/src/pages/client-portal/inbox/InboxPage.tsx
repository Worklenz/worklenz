import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeftOutlined, InboxOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Empty, Flex, Select, Typography, theme } from '@/shared/antd-imports';
import { useGetPortalOrganizationsQuery } from '@/api/client-portal/portal-access-api';
import { useGetPortalInboxQuery } from '@/api/client-portal/portal-board-api';
import { PortalLoader } from '@/components/client-portal/v2/PortalLoader';
import { useDebouncedMediaQuery } from '@/hooks/useDebouncedMediaQuery';
import type { InboxItemType } from '@/types/client-portal/v2/inbox';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { NewDiscussionModal } from '../discussions/NewDiscussionModal';
import { portalPaths } from '../portal-paths';
import { InboxDetail } from './InboxDetail';
import { InboxList } from './InboxList';
import { FILTER_COPY } from './inbox-copy';
import {
  INBOX_TYPES,
  parseInboxSelection,
  parseInboxType,
  toInboxItemParam,
  type InboxSelection,
} from './inbox-params';

/** Below this the list and the detail take turns instead of sitting side by side. */
const NARROW_QUERY = '(max-width: 991px)';

/** Every open approval, change request, message and quote, split by who has to act next. */
const InboxPage = () => {
  const { t } = useTranslation('client-portal-v2-inbox');
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const isNarrow = useDebouncedMediaQuery(NARROW_QUERY);
  const [searchParams, setSearchParams] = useSearchParams();
  const [isStartingDiscussion, setIsStartingDiscussion] = useState(false);

  const type = parseInboxType(searchParams.get('type'));
  const clientId = searchParams.get('client_id') ?? undefined;
  const selection = parseInboxSelection(searchParams.get('item'));

  const query = useGetPortalInboxQuery({ type, client_id: clientId });
  const organizations = useGetPortalOrganizationsQuery({ limit: 100 });
  // `currentData` is empty while a new filter loads, so the previous filter's rows are never shown.
  const inbox = query.currentData?.body;
  const items = inbox?.items ?? [];

  const updateParams = (changes: Record<string, string | undefined>, replace = false) => {
    setSearchParams(
      current => {
        const next = new URLSearchParams(current);
        Object.entries(changes).forEach(([key, value]) => {
          if (value) next.set(key, value);
          else next.delete(key);
        });
        return next;
      },
      { replace }
    );
  };

  // Side by side, the first item opens by itself. Messages are skipped: opening one marks it read.
  // It is written to the URL so a refetch that reorders the list does not swap the open item.
  const firstItem = items.find(item => item.type !== 'message');
  const defaultParam =
    !isNarrow && !selection && firstItem ? toInboxItemParam(firstItem) : undefined;
  useEffect(() => {
    if (defaultParam) updateParams({ item: defaultParam }, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultParam]);

  const select = (next: InboxSelection) => updateParams({ item: toInboxItemParam(next) });
  const setType = (next?: InboxItemType) => updateParams({ type: next, item: undefined });

  const selectedItem = selection
    ? items.find(item => item.type === selection.type && item.id === selection.id)
    : undefined;
  const showList = !isNarrow || !selection;
  const showDetail = !isNarrow || Boolean(selection);

  const panelStyle = {
    background: token.colorBgContainer,
    border: `1px solid ${token.colorBorderSecondary}`,
    borderRadius: token.borderRadiusLG,
    overflow: 'hidden',
    minWidth: 0,
  };

  const renderList = () => {
    if (query.isError) {
      return (
        <Alert
          type="error"
          showIcon
          style={{ margin: 12 }}
          message={t('list.loadFailed', { defaultValue: 'The inbox could not be loaded.' })}
          action={
            <Button size="small" onClick={() => query.refetch()}>
              {t('retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      );
    }
    if (!inbox) {
      return (
        <div aria-busy="true" style={{ padding: 16 }}>
          <PortalLoader />
        </div>
      );
    }
    if (items.length === 0) {
      const isFiltered = Boolean(type || clientId);
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          style={{ padding: '24px 12px' }}
          description={
            isFiltered
              ? t('list.emptyFiltered', { defaultValue: 'Nothing open matches these filters.' })
              : t('list.empty', {
                  defaultValue:
                    'Nothing is waiting. Request an approval or start a discussion to reach a client.',
                })
          }
        >
          {isFiltered && (
            <Button
              onClick={() =>
                updateParams({ type: undefined, client_id: undefined, item: undefined })
              }
            >
              {t('list.clearFilters', { defaultValue: 'Clear filters' })}
            </Button>
          )}
        </Empty>
      );
    }
    return <InboxList items={items} selected={selection} onSelect={select} />;
  };

  const clientLabel = t('filter.client', { defaultValue: 'Client' });

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="flex-end" gap={16} wrap="wrap">
        <div>
          <Typography.Title level={4} style={{ margin: 0, fontSize: 22 }}>
            {t('page.title', { defaultValue: 'Inbox' })}
          </Typography.Title>
          <Typography.Text type="secondary">
            {t('page.description', {
              defaultValue: 'Approvals, change requests, client messages and quotes in one place.',
            })}
          </Typography.Text>
        </div>
        <Flex gap={8} wrap="wrap">
          <Button onClick={() => setIsStartingDiscussion(true)}>
            {t('page.newDiscussion', { defaultValue: 'New discussion' })}
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => navigate(portalPaths.newApproval({ organizationId: clientId }))}
          >
            {t('page.requestApproval', { defaultValue: 'Request approval' })}
          </Button>
        </Flex>
      </Flex>

      <nav aria-label={t('page.allPages', { defaultValue: 'Full lists' })}>
        <Flex gap={16} wrap="wrap">
          <Link to={portalPaths.approvals}>
            {t('page.allApprovals', { defaultValue: 'All approvals' })}
          </Link>
          <Link to={portalPaths.changeRequests}>
            {t('page.allChangeRequests', { defaultValue: 'All change requests' })}
          </Link>
          <Link to={portalPaths.discussions}>
            {t('page.allMessages', { defaultValue: 'All messages' })}
          </Link>
        </Flex>
      </nav>

      <Flex justify="space-between" align="center" gap={12} wrap="wrap">
        <Flex
          gap={8}
          wrap="wrap"
          role="group"
          aria-label={t('filter.type', { defaultValue: 'Type' })}
        >
          {[undefined, ...INBOX_TYPES].map(option => {
            const key = option ?? 'all';
            const isActive = type === option;
            return (
              <Button
                key={key}
                shape="round"
                aria-pressed={isActive}
                type={isActive ? 'primary' : 'default'}
                ghost={isActive}
                onClick={() => setType(option)}
              >
                {t(FILTER_COPY[key].key, { defaultValue: FILTER_COPY[key].defaultValue })}
                {inbox ? ` ${inbox.counts[key]}` : ''}
              </Button>
            );
          })}
        </Flex>
        <Select<string>
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ minWidth: 200 }}
          value={clientId}
          loading={organizations.isLoading}
          aria-label={clientLabel}
          placeholder={t('filter.allClients', { defaultValue: 'All clients' })}
          onChange={value => updateParams({ client_id: value, item: undefined })}
          options={(organizations.data?.body?.items ?? []).map(organization => ({
            value: organization.id,
            label: decodeHtmlEntities(organization.name),
          }))}
        />
      </Flex>

      <Flex gap={16} align="flex-start">
        {showList && (
          <div style={{ ...panelStyle, flex: isNarrow ? '1 1 auto' : '0 0 340px' }}>
            {renderList()}
          </div>
        )}
        {showDetail && (
          <section
            aria-label={t('detail.label', { defaultValue: 'Selected item' })}
            style={{ ...panelStyle, flex: '1 1 auto' }}
          >
            {isNarrow && (
              <Button
                type="link"
                icon={<ArrowLeftOutlined />}
                style={{ marginTop: 8 }}
                onClick={() => updateParams({ item: undefined })}
              >
                {t('detail.back', { defaultValue: 'Back to the inbox' })}
              </Button>
            )}
            {selection ? (
              <InboxDetail selection={selection} item={selectedItem} />
            ) : (
              <Empty
                style={{ padding: '48px 12px' }}
                image={<InboxOutlined style={{ fontSize: 40, color: token.colorTextQuaternary }} />}
                description={t('detail.pick', { defaultValue: 'Select an item to see it here.' })}
              />
            )}
          </section>
        )}
      </Flex>

      {isStartingDiscussion && (
        <NewDiscussionModal
          organizationId={clientId}
          onClose={() => setIsStartingDiscussion(false)}
          onCreated={thread => updateParams({ type: undefined, item: `message:${thread.id}` })}
        />
      )}
    </Flex>
  );
};

export default InboxPage;
