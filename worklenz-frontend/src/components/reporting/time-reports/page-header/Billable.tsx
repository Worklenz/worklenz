import { setSelectOrDeselectBillable } from '@/features/reporting/time-reports/time-reports-overview.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import {
  Button,
  Checkbox,
  Dropdown,
  MenuProps,
  Space,
  Divider,
  CaretDownFilled,
} from '@/shared/antd-imports';
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

const Billable: React.FC = () => {
  const { t } = useTranslation('time-report');
  const dispatch = useAppDispatch();

  const { billable } = useAppSelector(state => state.timeReportsOverviewReducer);

  // Calculate active filters count
  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (billable.billable) count++;
    if (billable.nonBillable) count++;
    return count;
  }, [billable.billable, billable.nonBillable]);

  // Check if all options are selected
  const isAllSelected = billable.billable && billable.nonBillable;
  const isNoneSelected = !billable.billable && !billable.nonBillable;

  // Handle select all
  const handleSelectAll = () => {
    dispatch(
      setSelectOrDeselectBillable({
        billable: true,
        nonBillable: true,
      })
    );
  };

  // Handle clear all
  const handleClearAll = () => {
    dispatch(
      setSelectOrDeselectBillable({
        billable: false,
        nonBillable: false,
      })
    );
  };

  // Dropdown items for the menu
  const menuItems: MenuProps['items'] = [
    {
      key: 'header',
      label: (
        <div className="wl-pop-head">
          {t('filterByBillableStatus')}
        </div>
      ),
      disabled: true,
    },
    {
      key: 'actions',
      label: (
        <div style={{ padding: '2px 4px', marginBottom: '2px' }}>
          <Space size="small">
            <Button
              type="link"
              size="small"
              onClick={handleSelectAll}
              disabled={isAllSelected}
            >
              {t('selectAll')}
            </Button>
            <Divider type="vertical" style={{ margin: '0 2px' }} />
            <Button
              type="link"
              size="small"
              onClick={handleClearAll}
              disabled={isNoneSelected}
            >
              {t('clearAll')}
            </Button>
          </Space>
        </div>
      ),
      disabled: true,
    },
    {
      key: 'billable',
      label: (
        <div
          style={{
            padding: '4px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            borderRadius: 6,
            transition: 'background-color 0.2s',
          }}
        >
          <Checkbox checked={billable.billable}>
            <span>{t('billable')}</span>
          </Checkbox>
        </div>
      ),
      onClick: () => {
        dispatch(setSelectOrDeselectBillable({ ...billable, billable: !billable.billable }));
      },
    },
    {
      key: 'nonBillable',
      label: (
        <div
          style={{
            padding: '4px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            borderRadius: 6,
            transition: 'background-color 0.2s',
          }}
        >
          <Checkbox checked={billable.nonBillable}>
            <span>{t('nonBillable')}</span>
          </Checkbox>
        </div>
      ),
      onClick: () => {
        dispatch(setSelectOrDeselectBillable({ ...billable, nonBillable: !billable.nonBillable }));
      },
    },
  ];

  // Button text based on selection state
  const getButtonText = () => {
    if (isNoneSelected) return t('billable');
    if (isAllSelected) return t('allBillableTypes');
    if (billable.billable && !billable.nonBillable) return t('billable');
    if (!billable.billable && billable.nonBillable) return t('nonBillable');
    return t('billable');
  };

  return (
    <div>
      <Dropdown
        menu={{ items: menuItems }}
        placement="bottomLeft"
        trigger={['click']}
        overlayClassName="billable-filter-dropdown"
      >
        <Button className="wl-filter">
          {getButtonText()}
          <CaretDownFilled />
        </Button>
      </Dropdown>
    </div>
  );
};

export default Billable;
