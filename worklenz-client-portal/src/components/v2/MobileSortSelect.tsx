import React from 'react';
import { Flex, Select, Typography } from '@/shared/antd-imports';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { PortalSort } from './usePortalSort';

export interface MobileSortOption {
  value: string;
  label: string;
}

type SortKind = 'text' | 'num' | 'date';

const SORT_LABELS: Record<SortKind, { asc: [string, string]; desc: [string, string] }> = {
  text: { asc: ['common.sort.asc', '{{field}} (A–Z)'], desc: ['common.sort.desc', '{{field}} (Z–A)'] },
  num: {
    asc: ['common.sort.numAsc', '{{field}} (low to high)'],
    desc: ['common.sort.numDesc', '{{field}} (high to low)'],
  },
  date: {
    asc: ['common.sort.dateAsc', '{{field}} (oldest first)'],
    desc: ['common.sort.dateDesc', '{{field}} (newest first)'],
  },
};

/** The ascending and descending choices for one sortable column. */
export const sortPair = (t: TFunction, key: string, field: string, kind: SortKind = 'text'): MobileSortOption[] =>
  (['asc', 'desc'] as const).map(direction => {
    const [labelKey, defaultValue] = SORT_LABELS[kind][direction];
    return { value: `${key}:${direction}`, label: t(labelKey, { field, defaultValue }) };
  });

interface MobileSortSelectProps {
  sorting: Pick<PortalSort, 'sort' | 'order' | 'applySorter'>;
  options: MobileSortOption[];
  onResetPage: () => void;
}

/** Labelled sort dropdown shown above mobile cards where desktop table headers are absent. */
export const MobileSortSelect: React.FC<MobileSortSelectProps> = ({ sorting, options, onResetPage }) => {
  const { t } = useTranslation();
  const sortLabel = t('projects.sort.label', { defaultValue: 'Sort by' });
  const rawValue = sorting.sort && sorting.order ? `${sorting.sort}:${sorting.order}` : 'default';
  const sortValue = options.some(option => option.value === rawValue) ? rawValue : 'default';

  const selectOptions: MobileSortOption[] = [
    { value: 'default', label: t('projects.sort.default', { defaultValue: 'Default order' }) },
    ...options,
  ];

  return (
    <Flex align="center" gap={8}>
      <Typography.Text type="secondary" style={{ fontSize: 13, flexShrink: 0 }}>
        {sortLabel}
      </Typography.Text>
      <Select
        value={sortValue}
        aria-label={sortLabel}
        virtual={false}
        style={{ flex: 1, minWidth: 160 }}
        options={selectOptions}
        onChange={value => {
          if (value === 'default') {
            sorting.applySorter({});
          } else {
            const [columnKey, dir] = value.split(':');
            sorting.applySorter({ columnKey, order: dir === 'desc' ? 'descend' : 'ascend' });
          }
          onResetPage();
        }}
      />
    </Flex>
  );
};
