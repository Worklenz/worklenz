import { useTranslation } from 'react-i18next';
import { Flex, theme } from '@/shared/antd-imports';
import { formatRelativeTime } from '@/components/client-portal/v2/format';
import type { InboxItem, InboxSide } from '@/types/client-portal/v2/inbox';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { SHARE_NS, isNudgedToday } from '../share/share-helpers';
import { REASON_COPY, SIDE_COPY, TYPE_COPY } from './inbox-copy';
import { toInboxItemParam, type InboxSelection } from './inbox-params';

const SIDES: InboxSide[] = ['you', 'client'];

interface InboxListProps {
  items: InboxItem[];
  selected: InboxSelection | null;
  onSelect: (selection: InboxSelection) => void;
}

/** Open items in two groups: what the team has to act on, then what is with the client. */
export const InboxList = ({ items, selected, onSelect }: InboxListProps) => {
  const { t, i18n } = useTranslation('client-portal-v2-inbox');
  const { t: tShare } = useTranslation(SHARE_NS);
  const { token } = theme.useToken();
  const selectedParam = selected ? toInboxItemParam(selected) : null;

  const renderItem = (item: InboxItem) => {
    const isActive = toInboxItemParam(item) === selectedParam;
    const heading = decodeHtmlEntities(item.title);
    return (
      <li key={toInboxItemParam(item)}>
        <button
          type="button"
          onClick={() => onSelect({ type: item.type, id: item.id })}
          aria-current={isActive ? 'true' : undefined}
          style={{
            display: 'block',
            width: '100%',
            textAlign: 'start',
            padding: '12px 16px',
            border: 'none',
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            background: isActive ? token.colorPrimaryBg : 'transparent',
            color: token.colorText,
            font: 'inherit',
            cursor: 'pointer',
          }}
        >
          <Flex
            component="span"
            justify="space-between"
            gap={8}
            style={{ fontSize: 12, color: token.colorTextSecondary }}
          >
            <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {t(TYPE_COPY[item.type].key, { defaultValue: TYPE_COPY[item.type].defaultValue })} ·{' '}
              {decodeHtmlEntities(item.client_name)}
            </span>
            <span style={{ flexShrink: 0 }}>
              {formatRelativeTime(item.updated_at, i18n.language)}
            </span>
          </Flex>
          <span style={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>
            {item.ref ? `${item.ref} · ${heading}` : heading}
          </span>
          <span style={{ display: 'block', fontSize: 13, color: token.colorTextSecondary }}>
            {t(REASON_COPY[item.reason].key, {
              defaultValue: REASON_COPY[item.reason].defaultValue,
            })}
          </span>
          {isNudgedToday(item.last_nudge) && item.last_nudge && (
            <span
              style={{
                display: 'block',
                fontSize: 12,
                color: token.colorTextSecondary,
                marginTop: 2,
              }}
            >
              {tShare('nudge.nudgedTodayBy', {
                name: item.last_nudge.by_name,
                defaultValue: 'Nudged today by {{name}}',
              })}
            </span>
          )}
          {item.excerpt && (
            <span
              style={{
                display: 'block',
                fontSize: 13,
                color: token.colorTextTertiary,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {decodeHtmlEntities(item.excerpt)}
            </span>
          )}
        </button>
      </li>
    );
  };

  return (
    <>
      {SIDES.map(side => {
        const group = items.filter(item => item.side === side);
        if (group.length === 0) return null;
        const label = t(SIDE_COPY[side].key, { defaultValue: SIDE_COPY[side].defaultValue });
        return (
          <section key={side} aria-label={label}>
            <h2
              style={{
                margin: 0,
                padding: '8px 16px',
                fontSize: 12,
                fontWeight: 600,
                textTransform: 'uppercase',
                color: token.colorTextSecondary,
                background: token.colorFillQuaternary,
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              {label} · {group.length}
            </h2>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>{group.map(renderItem)}</ul>
          </section>
        );
      })}
    </>
  );
};
