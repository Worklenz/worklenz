import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppSelector } from '@/hooks/useAppSelector';
import type { IApprovedOnlyMeta } from '@/types/common.types';

/**
 * What one report needs for the approved-time setting. `meta` stays undefined while the setting is
 * off, so requests, exports and the screen are then as they were.
 */
export const useApprovedOnly = () => {
  const { t } = useTranslation('time-report');
  const showAll = useAppSelector(state => state.approvedOnlyReducer.showAll);
  const [meta, setMeta] = useState<IApprovedOnlyMeta | undefined>(undefined);

  return {
    showAll,
    meta,
    setMeta,
    /** Drawn onto PNG exports; null when the figures are not filtered. */
    exportLabel: meta?.applied
      ? t('approvedOnly.label', { defaultValue: 'Approved time only' })
      : null,
  };
};
