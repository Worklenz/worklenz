import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { EyeOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Flex, Input, Typography, theme } from '@/shared/antd-imports';
import PillToggle from '@/pages/home/PillToggle';
import { useGetClientBoardQuery } from '@/api/client-portal/portal-board-api';
import {
  PortalPagedTable,
  useDebouncedValue,
  usePortalPaging,
} from '@/components/client-portal/v2';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import {
  MixpanelEvents,
  ClientPortalEventProps,
  ClientPortalActionEventProps,
} from '@/types/mixpanel-events.types';
import type { ClientBoardFilter, ClientBoardRow } from '@/types/client-portal/v2/board';
import { portalPaths } from '../../portal-paths';
import { AddClientDialog } from './AddClientDialog';
import { ClientSortMenu } from './ClientSortMenu';
import {
  BoardPreferences,
  FILTERS,
  MANAGE_CLIENTS_PATH,
  clientHubPath,
  readBoardPreferences,
  saveBoardPreferences,
} from './board-helpers';
import { useClientBoardColumns } from './useClientBoardColumns';

const TABLE_PANEL_ID = 'clients-board';

/** The client list: who you work for, what is running and what needs you. */
const ClientsBoard = () => {
  const { t } = useTranslation('client-portal-v2-board');
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const isAdmin = useIsPortalAdmin();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const paging = usePortalPaging();
  const columns = useClientBoardColumns();

  const [preferences, setPreferences] = useState<BoardPreferences>(readBoardPreferences);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search).trim();
  const [isAddOpen, setIsAddOpen] = useState(false);

  const query = useGetClientBoardQuery({
    filter: preferences.filter,
    sort: preferences.sort,
    reverse: preferences.reverse || undefined,
    search: debouncedSearch || undefined,
    page: paging.page,
    limit: paging.limit,
  });
  const list = query.data?.body;
  const counts = list?.counts;

  const updatePreferences = (patch: Partial<BoardPreferences>) => {
    const next = { ...preferences, ...patch };
    setPreferences(next);
    saveBoardPreferences(next);
    paging.reset();
  };

  useEffect(() => {
    paging.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  // A client leaving the filter can empty a later page: step back to the last page that has rows.
  useEffect(() => {
    if (list && list.items.length === 0 && list.total > 0 && paging.page > 1) {
      paging.setPage(Math.max(1, Math.ceil(list.total / paging.limit)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list]);

  // Track the page visit once, as soon as the totals are known (or the request has failed).
  const hasTrackedVisit = useRef(false);
  useEffect(() => {
    if (query.isLoading || hasTrackedVisit.current) return;
    hasTrackedVisit.current = true;

    const pageEventProps: ClientPortalEventProps = {
      page: 'clients',
      section: 'client_portal',
      total_items: counts?.all ?? 0,
      source: 'direct_visit',
    };
    trackMixpanelEvent(MixpanelEvents.CLIENT_PORTAL_PAGE_VISITED, pageEventProps);
  }, [query.isLoading, counts, trackMixpanelEvent]);

  const handleAddClient = () => {
    const actionProps: ClientPortalActionEventProps = {
      action_type: 'create',
      item_type: 'client',
      page: 'clients',
      section: 'client_portal',
      source: 'add_client_button',
    };
    trackMixpanelEvent(MixpanelEvents.CLIENT_PORTAL_CLIENT_CREATED, actionProps);
    setIsAddOpen(true);
  };

  const emptyState = () => {
    if (debouncedSearch) {
      return (
        <Flex vertical align="center" gap={8}>
          <span>
            {t('empty.noMatches', {
              search: debouncedSearch,
              defaultValue: 'No clients match “{{search}}” in this view.',
            })}
          </span>
          <Button onClick={() => setSearch('')}>
            {t('empty.clearSearch', { defaultValue: 'Clear search' })}
          </Button>
        </Flex>
      );
    }
    if (!counts || counts.all === 0) {
      return (
        <Flex vertical align="center" gap={8}>
          <span>
            {isAdmin
              ? t('empty.noClients', {
                  defaultValue: 'No clients yet. Add your first client to get started.',
                })
              : t('empty.noOwnClients', {
                  defaultValue: 'You are not the account owner of any client right now.',
                })}
          </span>
          {isAdmin && (
            <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={handleAddClient}>
              {t('addClient', { defaultValue: 'Add client' })}
            </Button>
          )}
        </Flex>
      );
    }
    return (
      <Flex vertical align="center" gap={8}>
        <span>
          {preferences.filter === 'attention'
            ? t('empty.noAttention', { defaultValue: 'Nothing needs your attention right now.' })
            : t('empty.noActive', { defaultValue: 'No clients with active work right now.' })}
        </span>
        <Button onClick={() => updatePreferences({ filter: 'all' })}>
          {t('empty.showAll', { count: counts.all, defaultValue: 'Show all {{count}}' })}
        </Button>
      </Flex>
    );
  };

  const inactiveCount = counts ? counts.all - counts.active : 0;

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="flex-end" wrap="wrap" gap={16}>
        <div>
          <Typography.Title level={1} style={{ margin: 0, fontSize: 22, lineHeight: '30px' }}>
            {t('title', { defaultValue: 'Clients' })}
          </Typography.Title>
          <Typography.Text type="secondary">
            {t('subtitle', {
              defaultValue: 'Who you work for, what’s running and what needs you.',
            })}
          </Typography.Text>
        </div>
        <Flex gap={8} wrap="wrap">
          <Input
            allowClear
            type="search"
            prefix={<SearchOutlined aria-hidden style={{ color: token.colorTextTertiary }} />}
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder={t('searchPlaceholder', { defaultValue: 'Search clients or contacts' })}
            aria-label={t('searchLabel', { defaultValue: 'Search clients' })}
            style={{ width: 240, maxWidth: '100%' }}
          />
          {isAdmin && (
            <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={handleAddClient}>
              {t('addClient', { defaultValue: 'Add client' })}
            </Button>
          )}
        </Flex>
      </Flex>

      <nav aria-label={t('links.label', { defaultValue: 'Client tools' })}>
        <Flex gap={16} wrap="wrap">
          {isAdmin && (
            <Link to={MANAGE_CLIENTS_PATH}>
              {t('links.manage', { defaultValue: 'Manage clients and users' })}
            </Link>
          )}
          <Link to={portalPaths.projects}>
            {t('links.projects', { defaultValue: 'Portal projects' })}
          </Link>
          {isAdmin && (
            <Link to={portalPaths.overview}>
              {t('links.overview', { defaultValue: 'Overview dashboard' })}
            </Link>
          )}
          <Link to={portalPaths.preview}>
            <EyeOutlined aria-hidden style={{ marginInlineEnd: 6 }} />
            {t('links.preview', { defaultValue: 'Preview as client' })}
          </Link>
        </Flex>
      </nav>

      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <PillToggle<ClientBoardFilter>
          value={preferences.filter}
          onChange={filter => updatePreferences({ filter })}
          ariaLabel={t('filter.label', { defaultValue: 'Filter clients' })}
          selectionRole="tab"
          tabPanelId={TABLE_PANEL_ID}
          style={{ height: token.controlHeight, boxSizing: 'border-box', maxWidth: '100%' }}
          options={FILTERS.map(filter => ({
            value: filter.value,
            label: (
              <span>
                {t(filter.key, { defaultValue: filter.defaultValue })}
                {counts && <span style={{ marginInlineStart: 6 }}>{counts[filter.value]}</span>}
              </span>
            ),
          }))}
        />
        <ClientSortMenu
          sort={preferences.sort}
          reverse={preferences.reverse}
          onSortChange={sort => updatePreferences({ sort })}
          onReverseChange={reverse => updatePreferences({ reverse })}
        />
      </Flex>

      <div
        id={TABLE_PANEL_ID}
        role="tabpanel"
        aria-labelledby={`${TABLE_PANEL_ID}-tab-${preferences.filter}`}
        aria-busy={query.isFetching}
      >
        <PortalPagedTable<ClientBoardRow>
          ariaLabel={t('title', { defaultValue: 'Clients' })}
          columns={columns}
          rows={list?.items ?? []}
          rowKey={row => row.id}
          total={list?.total ?? 0}
          paging={paging}
          loading={query.isLoading}
          isError={query.isError}
          onRetry={() => void query.refetch()}
          emptyText={emptyState()}
          onRowClick={row => navigate(clientHubPath(row.id))}
        />
      </div>

      {preferences.filter === 'active' &&
        !debouncedSearch &&
        !query.isError &&
        inactiveCount > 0 && (
          <Flex align="center" wrap="wrap" gap={8}>
            <Typography.Text type="secondary">
              {t('inactiveNote', {
                count: inactiveCount,
                defaultValue_one: '{{count}} client with no active work is under All.',
                defaultValue: '{{count}} clients with no active work are under All.',
              })}
            </Typography.Text>
            <Button
              type="link"
              style={{ padding: 0 }}
              onClick={() => updatePreferences({ filter: 'all' })}
            >
              {t('empty.showAll', { count: counts?.all ?? 0, defaultValue: 'Show all {{count}}' })}
            </Button>
          </Flex>
        )}

      {isAdmin && <AddClientDialog open={isAddOpen} onClose={() => setIsAddOpen(false)} />}
    </Flex>
  );
};

/** `?view=users` used to be a tab of this page; it now lives on the manage page. */
const ClientsBoardPage = () => {
  const [searchParams] = useSearchParams();
  const { search } = useLocation();

  if (searchParams.get('view') === 'users') {
    return <Navigate to={{ pathname: MANAGE_CLIENTS_PATH, search }} replace />;
  }
  return <ClientsBoard />;
};

export default ClientsBoardPage;
