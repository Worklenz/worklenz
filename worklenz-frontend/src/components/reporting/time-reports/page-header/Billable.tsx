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
  theme,
  CaretDownFilled,
  CheckCircleFilled,
} from '@/shared/antd-imports';
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

const Billable: React.FC = () => {
  const { t } = useTranslation('time-report');
  const dispatch = useAppDispatch();
  const { token } = theme.useToken();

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

  // Theme-aware colors matching improved task filters
  const isDark = token.colorBgContainer !== '#ffffff';
  const colors = {
    headerText: isDark ? '#7c8392' : '#555b69',
    borderColor: isDark ? '#3b3f4b' : '#eceef2',
    linkActive: isDark ? '#d9dce3' : '#1f65e0',
    linkDisabled: isDark ? '#7c8392' : '#d9dce3',
    successColor: isDark ? '#2b9a66' : '#2b9a66',
    errorColor: isDark ? '#e5484d' : '#e5484d',
    buttonBorder: isDark ? '#2b2e38' : '#d9dce3',
    buttonText:
      activeFiltersCount > 0 ? (isDark ? 'white' : '#22252c') : isDark ? '#d9dce3' : '#555b69',
    buttonBg:
      activeFiltersCount > 0 ? (isDark ? '#3b3f4b' : '#f5f6f8') : isDark ? '#111318' : 'white',
    dropdownBg: isDark ? '#191b21' : 'white',
    dropdownBorder: isDark ? '#2b2e38' : '#d9dce3',
  };

  // Dropdown items for the menu
  const menuItems: MenuProps['items'] = [
    {
      key: 'header',
      label: (
        <div
          style={{
            padding: '4px 4px 2px',
            fontWeight: 600,
            fontSize: '12px',
            color: colors.headerText,
            borderBottom: `1px solid ${colors.borderColor}`,
            marginBottom: '2px',
          }}
        >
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
              style={{
                padding: '0 2px',
                height: 'auto',
                fontSize: '11px',
                color: isAllSelected ? colors.linkDisabled : colors.linkActive,
              }}
            >
              {t('selectAll')}
            </Button>
            <Divider type="vertical" style={{ margin: '0 2px' }} />
            <Button
              type="link"
              size="small"
              onClick={handleClearAll}
              disabled={isNoneSelected}
              style={{
                padding: '0 2px',
                height: 'auto',
                fontSize: '11px',
                color: isNoneSelected ? colors.linkDisabled : colors.errorColor,
              }}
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
            borderRadius: '4px',
            transition: 'background-color 0.2s',
          }}
        >
          <Checkbox checked={billable.billable} style={{ fontSize: '14px' }}>
            <span style={{ marginLeft: '2px', fontSize: '14px' }}>{t('billable')}</span>
          </Checkbox>
          {billable.billable && (
            <CheckCircleFilled style={{ color: colors.successColor, fontSize: '10px' }} />
          )}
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
            borderRadius: '4px',
            transition: 'background-color 0.2s',
          }}
        >
          <Checkbox checked={billable.nonBillable} style={{ fontSize: '14px' }}>
            <span style={{ marginLeft: '2px', fontSize: '14px' }}>{t('nonBillable')}</span>
          </Checkbox>
          {billable.nonBillable && (
            <CheckCircleFilled style={{ color: colors.successColor, fontSize: '10px' }} />
          )}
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
        overlayStyle={{
          maxHeight: '330px',
          overflowY: 'auto',
          boxShadow: isDark
            ? '0 6px 16px 0 rgba(0, 0, 0, 0.32), 0 3px 6px -4px rgba(0, 0, 0, 0.32), 0 9px 28px 8px rgba(0, 0, 0, 0.20)'
            : '0 6px 16px 0 rgba(0, 0, 0, 0.08), 0 3px 6px -4px rgba(0, 0, 0, 0.12), 0 9px 28px 8px rgba(0, 0, 0, 0.05)',
          borderRadius: '8px',
          border: `1px solid ${colors.dropdownBorder}`,
          backgroundColor: colors.dropdownBg,
        }}
        overlayClassName="billable-filter-dropdown"
      >
        <Button size="small" style={{ fontSize: 12, borderRadius: 7 }}>
          {getButtonText()}
          <CaretDownFilled style={{ fontSize: 10, marginLeft: 4 }} />
        </Button>
      </Dropdown>
    </div>
  );
};

export default Billable;
