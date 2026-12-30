import {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Badge,
  Button,
  Divider,
  Empty,
  Flex,
  Grid,
  Input,
  Spin,
  Tag,
  Typography,
  theme,
} from 'antd';
import { ArrowLeftOutlined, LockOutlined } from '@ant-design/icons';
import {
  IntegrationCenterContext,
  type IntegrationCenterContextValue,
} from './integration-center-context';
import type {
  IntegrationCenterEntry,
  IntegrationCenterScope,
  IntegrationSourceDefinition,
  IntegrationSourceProps,
  IntegrationSourceState,
} from './integration-center.types';

const CATEGORY_ORDER = ['messaging', 'issue-tracking', 'import', 'ai-assistants'];

interface IntegrationCenterProps {
  scope: IntegrationCenterScope;
  sources: IntegrationSourceDefinition[];
  projectId?: string;
  projectName?: string;
  onClose?: () => void;
  /** Entry to open first, e.g. after an OAuth redirect. */
  initialSelectedId?: string;
}

const isActive = (entry: IntegrationCenterEntry) =>
  entry.status === 'connected' || entry.status === 'attention';

/** Renders one source. Memoized so list updates do not re-render sources. */
const SourceMount = memo(function SourceMount({
  component: Component,
  projectId,
}: { component: IntegrationSourceDefinition['component'] } & IntegrationSourceProps) {
  return (
    <Suspense fallback={null}>
      <Component projectId={projectId} />
    </Suspense>
  );
});

export function IntegrationCenter({
  scope,
  sources,
  projectId,
  projectName,
  onClose,
  initialSelectedId,
}: IntegrationCenterProps) {
  const { t } = useTranslation('settings/integrations');
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const isDesktop = Boolean(screens.lg);
  const listLabelId = useId();

  const [sourceStates, setSourceStates] = useState<Record<string, IntegrationSourceState>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);
  const [panelElement, setPanelElement] = useState<HTMLDivElement | null>(null);
  const hostsRef = useRef(new Map<string, HTMLElement>());
  const [hostsVersion, setHostsVersion] = useState(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const publish = useCallback((sourceId: string, state: IntegrationSourceState | null) => {
    setSourceStates(previous => {
      if (!state) {
        if (!(sourceId in previous)) return previous;
        const next = { ...previous };
        delete next[sourceId];
        return next;
      }
      return { ...previous, [sourceId]: state };
    });
  }, []);

  const registerHost = useCallback((id: string, host: HTMLElement) => {
    hostsRef.current.set(id, host);
    setHostsVersion(version => version + 1);
    return () => {
      if (hostsRef.current.get(id) === host) hostsRef.current.delete(id);
      setHostsVersion(version => version + 1);
    };
  }, []);

  const contextValue = useMemo<IntegrationCenterContextValue>(
    () => ({
      scope,
      projectId,
      projectName,
      close: () => onCloseRef.current?.(),
      select: setSelectedId,
      publish,
      registerHost,
    }),
    [scope, projectId, projectName, publish, registerHost]
  );

  const entries = useMemo(
    () =>
      Object.values(sourceStates)
        .flatMap(state => state.entries)
        .sort(
          (a, b) =>
            Number(isActive(b)) - Number(isActive(a)) ||
            (a.order ?? 100) - (b.order ?? 100) ||
            a.name.localeCompare(b.name)
        ),
    [sourceStates]
  );
  const isLoading = Object.values(sourceStates).some(state => state.loading);
  const failedSources = Object.entries(sourceStates).filter(([, state]) => state.error);

  const categories = useMemo(() => {
    const present = [...new Set(entries.map(entry => entry.category))];
    return present.sort((a, b) => {
      const rank = (value: string) =>
        CATEGORY_ORDER.includes(value) ? CATEGORY_ORDER.indexOf(value) : CATEGORY_ORDER.length;
      return rank(a) - rank(b) || a.localeCompare(b);
    });
  }, [entries]);
  const activeCategory = category === 'all' || categories.includes(category) ? category : 'all';

  const query = searchQuery.trim().toLocaleLowerCase();
  const visible = entries.filter(
    entry =>
      (activeCategory === 'all' || entry.category === activeCategory) &&
      (!query ||
        [entry.name, entry.description, entry.summary, ...(entry.keywords ?? [])]
          .filter(Boolean)
          .join(' ')
          .toLocaleLowerCase()
          .includes(query))
  );
  const activeId = visible.some(entry => entry.id === selectedId)
    ? selectedId
    : isDesktop
      ? (visible[0]?.id ?? null)
      : null;
  const activeEntry = visible.find(entry => entry.id === activeId) ?? null;
  const connectedEntries = visible.filter(isActive);
  const availableEntries = visible.filter(entry => !isActive(entry));

  // Move the selected entry's detail host into the panel.
  useLayoutEffect(() => {
    if (!panelElement) return;
    const host = activeId ? hostsRef.current.get(activeId) : undefined;
    if (host) panelElement.replaceChildren(host);
    else panelElement.replaceChildren();
  }, [panelElement, activeId, hostsVersion]);

  // Keep keyboard focus inside the list when the selection changes on mobile.
  const backButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isDesktop && activeId) backButtonRef.current?.focus();
  }, [isDesktop, activeId]);

  const categoryLabel = (value: string) => {
    switch (value) {
      case 'all':
        return t('center.allCategories', { defaultValue: 'All' });
      case 'messaging':
        return t('center.messaging', { defaultValue: 'Communication' });
      case 'issue-tracking':
        return t('center.development', { defaultValue: 'Development' });
      case 'import':
        return t('center.imports', { defaultValue: 'Imports' });
      case 'ai-assistants':
        return t('center.aiAssistants', { defaultValue: 'AI assistants' });
      default:
        return value.charAt(0).toLocaleUpperCase() + value.slice(1).replace(/-/g, ' ');
    }
  };

  const statusLabel = (entry: IntegrationCenterEntry) => {
    if (entry.statusText) return entry.statusText;
    switch (entry.status) {
      case 'connected':
        return scope === 'project'
          ? t('center.configuredForProject', { defaultValue: 'Configured for this project' })
          : t('center.statusConnected', { defaultValue: 'Connected' });
      case 'attention':
        return t('center.statusAttention', { defaultValue: 'Needs attention' });
      case 'team':
        return t('center.statusTeamConnected', { defaultValue: 'Connected for your team' });
      case 'locked':
        return t('center.statusLocked', { defaultValue: 'Not included in your plan' });
      case 'loading':
        return t('center.statusLoading', { defaultValue: 'Checking status' });
      case 'unknown':
        return t('center.statusUnavailable', { defaultValue: 'Status unavailable' });
      default:
        return t('center.notConnected', { defaultValue: 'Not connected' });
    }
  };

  const badgeStatus = (entry: IntegrationCenterEntry) =>
    entry.status === 'connected'
      ? 'success'
      : entry.status === 'attention'
        ? 'error'
        : entry.status === 'team'
          ? 'processing'
          : 'default';

  const badgeTag = (entry: IntegrationCenterEntry, id?: string) =>
    entry.badgeLabel ? (
      <Tag
        id={id}
        color="blue"
        style={{
          marginInlineEnd: 0,
          fontSize: 10,
          lineHeight: '16px',
          paddingInline: 5,
          flexShrink: 0,
        }}
      >
        {entry.badgeLabel}
      </Tag>
    ) : null;

  const planTag = (entry: IntegrationCenterEntry) =>
    entry.planLabel ? (
      <Tag
        color={entry.status === 'locked' ? 'gold' : 'purple'}
        icon={entry.status === 'locked' ? <LockOutlined aria-hidden="true" /> : undefined}
        style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
      >
        {entry.planLabel}
      </Tag>
    ) : null;

  const iconBox = (entry: IntegrationCenterEntry, size: number) => (
    <span
      aria-hidden="true"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: token.borderRadius,
        background: token.colorFillAlter,
        border: `1px solid ${token.colorBorderSecondary}`,
        fontSize: Math.round(size * 0.55),
      }}
    >
      {entry.icon}
    </span>
  );

  const renderItem = (entry: IntegrationCenterEntry) => {
    const selected = entry.id === activeId;
    // Separate prefixes, so no entry ID can collide with another entry's badge.
    const descriptionId = `${listLabelId}-status-${entry.id}`;
    const badgeId = `${listLabelId}-badge-${entry.id}`;
    return (
      <li key={entry.id}>
        <button
          type="button"
          aria-label={entry.name}
          aria-describedby={
            entry.badgeLabel ? `${badgeId} ${descriptionId}` : descriptionId
          }
          aria-current={selected ? 'true' : undefined}
          onClick={() => setSelectedId(entry.id)}
          className="integration-center-item flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors"
          style={{
            background: selected ? token.colorPrimaryBg : undefined,
            border: 'none',
            cursor: 'pointer',
            color: token.colorText,
          }}
        >
          {iconBox(entry, 32)}
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <Typography.Text
                strong
                ellipsis
                style={{ color: selected ? token.colorPrimary : undefined }}
              >
                {entry.name}
              </Typography.Text>
              {badgeTag(entry, badgeId)}
              {planTag(entry)}
            </span>
            <span
              id={descriptionId}
              className="flex min-w-0 items-center gap-1.5"
              style={{ fontSize: 12 }}
            >
              {entry.status === 'loading' ? (
                <Spin size="small" />
              ) : entry.status !== 'available' && entry.status !== 'locked' ? (
                <Badge status={badgeStatus(entry)} />
              ) : null}
              <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
                {entry.status === 'available' || entry.status === 'locked'
                  ? categoryLabel(entry.category)
                  : entry.summary || statusLabel(entry)}
              </Typography.Text>
            </span>
          </span>
        </button>
      </li>
    );
  };

  const renderGroup = (title: string, group: IntegrationCenterEntry[]) =>
    group.length > 0 && (
      <section aria-label={title}>
        <Typography.Text
          type="secondary"
          className="block px-3 pb-1 pt-3"
          style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.4, textTransform: 'uppercase' }}
        >
          {title} · {group.length}
        </Typography.Text>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">{group.map(renderItem)}</ul>
      </section>
    );

  const hasFilters = Boolean(query) || activeCategory !== 'all';
  const showList = isDesktop || !activeEntry;
  const showPanel = Boolean(activeEntry) || (isDesktop && visible.length > 0);

  return (
    <IntegrationCenterContext.Provider value={contextValue}>
      {sources.map(source => (
        <SourceMount key={source.key} component={source.component} projectId={projectId} />
      ))}
      <div
        className="flex flex-col gap-4"
        style={{ '--ic-hover': token.colorFillTertiary } as CSSProperties}
      >
        <style>
          {
            '.integration-center-item:not([aria-current]):hover{background:var(--ic-hover)!important}'
          }
        </style>
        <Flex gap={12} wrap align="center">
          <Input.Search
            style={{ flex: '1 1 220px', maxWidth: isDesktop ? 320 : undefined }}
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            placeholder={t('center.searchPlaceholder', { defaultValue: 'Search integrations' })}
            aria-label={t('center.searchLabel', { defaultValue: 'Search integrations' })}
            allowClear
          />
          <Flex
            gap={6}
            wrap
            role="group"
            aria-label={t('center.categoryLabel', { defaultValue: 'Integration category' })}
          >
            {['all', ...categories].map(value => (
              <Button
                key={value}
                size="small"
                shape="round"
                color={activeCategory === value ? 'primary' : 'default'}
                variant={activeCategory === value ? 'filled' : 'text'}
                aria-pressed={activeCategory === value}
                onClick={() => setCategory(value)}
              >
                {categoryLabel(value)}
              </Button>
            ))}
          </Flex>
        </Flex>

        {failedSources.map(([sourceId, state]) => (
          <Alert
            key={sourceId}
            type="warning"
            showIcon
            message={state.error}
            action={
              state.onRetry && (
                <Button size="small" onClick={state.onRetry}>
                  {t('center.retry', { defaultValue: 'Retry' })}
                </Button>
              )
            }
          />
        ))}

        <div
          className="flex overflow-hidden"
          style={{
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadiusLG,
            minHeight: isDesktop ? 440 : undefined,
          }}
        >
          {showList && (
            <nav
              aria-labelledby={listLabelId}
              className={isDesktop ? 'w-72 shrink-0 overflow-y-auto p-2' : 'w-full p-2'}
              style={{
                borderInlineEnd: isDesktop ? `1px solid ${token.colorBorderSecondary}` : undefined,
                background: token.colorFillQuaternary,
              }}
            >
              <span id={listLabelId} className="sr-only">
                {t('center.listLabel', { defaultValue: 'Integrations' })}
              </span>
              {renderGroup(
                scope === 'project'
                  ? t('center.groupProject', { defaultValue: 'In this project' })
                  : t('center.groupConnected', { defaultValue: 'Connected' }),
                connectedEntries
              )}
              {renderGroup(
                t('center.groupAvailable', { defaultValue: 'Available' }),
                availableEntries
              )}
              {visible.length === 0 &&
                (isLoading || entries.length === 0 ? (
                  <Flex justify="center" className="py-8">
                    <Spin size="small" />
                  </Flex>
                ) : (
                  <Empty
                    className="py-6"
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={t('center.noResults', { defaultValue: 'No integrations found.' })}
                  >
                    {hasFilters && (
                      <Button
                        size="small"
                        onClick={() => {
                          setSearchQuery('');
                          setCategory('all');
                        }}
                      >
                        {t('center.clearFilters', { defaultValue: 'Clear filters' })}
                      </Button>
                    )}
                  </Empty>
                ))}
              {visible.length > 0 && isLoading && (
                <Flex justify="center" className="py-3">
                  <Spin size="small" />
                </Flex>
              )}
            </nav>
          )}
          {showPanel && (
            <section
              aria-label={activeEntry?.name}
              className="min-w-0 flex-1 overflow-y-auto"
              style={{ padding: isDesktop ? 24 : 16 }}
            >
              {!isDesktop && (
                <Button
                  ref={backButtonRef}
                  type="text"
                  size="small"
                  icon={<ArrowLeftOutlined aria-hidden="true" />}
                  onClick={() => setSelectedId(null)}
                  style={{ marginBottom: 12, paddingInline: 4 }}
                >
                  {t('center.backToList', { defaultValue: 'All integrations' })}
                </Button>
              )}
              {activeEntry && (
                <>
                  <Flex gap={16} align="flex-start">
                    {iconBox(activeEntry, 48)}
                    <div className="min-w-0 flex-1">
                      <Flex gap={8} align="center" wrap>
                        <Typography.Title level={4} style={{ margin: 0 }}>
                          {activeEntry.name}
                        </Typography.Title>
                        {badgeTag(activeEntry)}
                        {planTag(activeEntry)}
                      </Flex>
                      <div className="mt-1">
                        {activeEntry.status === 'loading' ? (
                          <Spin size="small" />
                        ) : (
                          <Badge
                            status={badgeStatus(activeEntry)}
                            text={statusLabel(activeEntry)}
                          />
                        )}
                      </div>
                    </div>
                  </Flex>
                  <Typography.Paragraph type="secondary" style={{ margin: '16px 0 0' }}>
                    {activeEntry.description}
                  </Typography.Paragraph>
                  <Divider style={{ margin: '16px 0' }} />
                </>
              )}
              <div ref={setPanelElement} />
            </section>
          )}
        </div>
      </div>
    </IntegrationCenterContext.Provider>
  );
}

export default IntegrationCenter;
