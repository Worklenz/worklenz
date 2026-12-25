import { useTranslation } from 'react-i18next';
import { CheckOutlined, DownOutlined, SwapOutlined } from '@ant-design/icons';
import { Button, Dropdown, Flex, Typography, theme } from '@/shared/antd-imports';
import type { MenuProps } from '@/shared/antd-imports';
import type { ClientBoardSort } from '@/types/client-portal/v2/board';
import { SORTS } from './board-helpers';

interface ClientSortMenuProps {
  sort: ClientBoardSort;
  reverse: boolean;
  onSortChange: (sort: ClientBoardSort) => void;
  onReverseChange: (reverse: boolean) => void;
}

const REVERSE_KEY = 'reverse';

export const ClientSortMenu = ({
  sort,
  reverse,
  onSortChange,
  onReverseChange,
}: ClientSortMenuProps) => {
  const { t } = useTranslation('client-portal-v2-board');
  const { token } = theme.useToken();

  const selected = SORTS.find(option => option.value === sort) ?? SORTS[0];
  const selectedLabel = t(selected.label.key, { defaultValue: selected.label.defaultValue });

  const check = (isOn: boolean) => (
    <CheckOutlined aria-hidden style={{ visibility: isOn ? 'visible' : 'hidden' }} />
  );

  const items: MenuProps['items'] = [
    {
      type: 'group',
      key: 'sorts',
      label: t('sort.heading', { defaultValue: 'Sort clients by' }),
      children: SORTS.map(option => ({
        key: option.value,
        icon: check(option.value === sort),
        'aria-current': option.value === sort ? ('true' as const) : undefined,
        label: (
          <div style={{ padding: '2px 0' }}>
            <div style={{ fontWeight: option.value === sort ? 600 : 500 }}>
              {t(option.label.key, { defaultValue: option.label.defaultValue })}
            </div>
            <div style={{ fontSize: 12, color: token.colorTextSecondary, whiteSpace: 'normal' }}>
              {t(option.description.key, { defaultValue: option.description.defaultValue })}
            </div>
          </div>
        ),
      })),
    },
    { type: 'divider' },
    {
      key: REVERSE_KEY,
      icon: reverse ? check(true) : <SwapOutlined aria-hidden rotate={90} />,
      label: (
        <Flex justify="space-between" align="center" gap={12}>
          <span>{t('sort.reverse', { defaultValue: 'Reverse order' })}</span>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('sort.remembered', { defaultValue: 'Your choice is remembered' })}
          </Typography.Text>
        </Flex>
      ),
    },
  ];

  const handleClick: MenuProps['onClick'] = ({ key }) => {
    if (key === REVERSE_KEY) {
      onReverseChange(!reverse);
      return;
    }
    const next = SORTS.find(option => option.value === key);
    if (next) onSortChange(next.value);
  };

  return (
    <Flex align="center" gap={8}>
      <Typography.Text type="secondary">
        {t('sort.sortBy', { defaultValue: 'Sort by' })}
      </Typography.Text>
      <Dropdown
        trigger={['click']}
        placement="bottomRight"
        autoFocus
        menu={{
          items,
          onClick: handleClick,
          selectedKeys: [sort],
          style: {
            width: 340,
            maxWidth: 'calc(100vw - 32px)',
            maxHeight: '70vh',
            overflow: 'auto',
          },
        }}
      >
        <Button
          aria-haspopup="menu"
          aria-label={
            reverse
              ? t('sort.buttonReversed', {
                  sort: selectedLabel,
                  defaultValue: 'Sort by {{sort}}, reversed',
                })
              : t('sort.button', { sort: selectedLabel, defaultValue: 'Sort by {{sort}}' })
          }
          style={{ minWidth: 200 }}
        >
          <Flex align="center" justify="space-between" gap={8} style={{ width: '100%' }}>
            <span>{selectedLabel}</span>
            <Flex align="center" gap={6}>
              {reverse && <SwapOutlined aria-hidden rotate={90} />}
              <DownOutlined aria-hidden style={{ fontSize: 11 }} />
            </Flex>
          </Flex>
        </Button>
      </Dropdown>
    </Flex>
  );
};
