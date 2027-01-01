import React, { useState, useMemo } from 'react';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import {
  setSelectOrDeselectAllUtilization,
  setSelectOrDeselectUtilization,
} from '@/features/reporting/time-reports/time-reports-overview.slice';
import {
  Button,
  Checkbox,
  Divider,
  Dropdown,
  Input,
  Avatar,
  Space,
  CaretDownFilled,
  CheckboxChangeEvent,
} from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';

const Utilization: React.FC = () => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation('time-report');
  const { utilization, loadingUtilization } = useAppSelector(
    state => state.timeReportsOverviewReducer
  );

  const [searchText, setSearchText] = useState('');
  const [selectAll, setSelectAll] = useState(true);

  // Calculate active filters count
  const activeFiltersCount = useMemo(() => {
    return utilization.filter(item => item.selected).length;
  }, [utilization]);

  // Check if all options are selected
  const isAllSelected = utilization.length > 0 && utilization.every(item => item.selected);
  const isNoneSelected = utilization.length > 0 && !utilization.some(item => item.selected);

  // Filter members based on search text
  const filteredItems = utilization.filter(item => {
    const translatedName = item.nameKey ? t(item.nameKey, { defaultValue: item.nameKey }) : item.name;
    return translatedName.toLowerCase().includes(searchText.toLowerCase());
  });

  // Handle checkbox change for individual members
  const handleCheckboxChange = (id: string, selected: boolean) => {
    dispatch(setSelectOrDeselectUtilization({ id, selected }));
  };

  const handleSelectAll = (e: CheckboxChangeEvent) => {
    const isChecked = e.target.checked;
    setSelectAll(isChecked);
    dispatch(setSelectOrDeselectAllUtilization(isChecked));
  };

  // Handle select all button click
  const handleSelectAllClick = () => {
    const newValue = !isAllSelected;
    setSelectAll(newValue);
    dispatch(setSelectOrDeselectAllUtilization(newValue));
  };

  // Handle clear all
  const handleClearAll = () => {
    setSelectAll(false);
    dispatch(setSelectOrDeselectAllUtilization(false));
  };

  const getButtonText = () => {
    if (isNoneSelected) return t('utilization');
    if (isAllSelected) return t('allUtilization');
    return `${t('utilization')} (${activeFiltersCount})`;
  };

  return (
    <Dropdown
      menu={undefined}
      placement="bottomLeft"
      trigger={['click']}
      popupRender={() => (
        <div className="wl-pop">
          {/* Header */}
          <div className="wl-pop-head">
            {t('utilization')}
          </div>

          {/* Actions */}
          <div className="wl-pop-actions">
            <Space size="small">
              <Button
                type="link"
                size="small"
                onClick={handleSelectAllClick}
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

          <div className="wl-pop-line" />

          {/* Items */}
          <div className="wl-pop-list">
            {filteredItems.map((ut, index) => (
              <div
                key={index}
                className="wl-pop-row"
              >
                <Checkbox
                  onClick={e => e.stopPropagation()}
                  checked={ut.selected}
                  onChange={e => handleCheckboxChange(ut.id, e.target.checked)}
                >
                  <span>{t(ut.nameKey, { defaultValue: ut.nameKey })}</span>
                </Checkbox>
              </div>
            ))}
          </div>
        </div>
      )}
    >
      <Button loading={loadingUtilization} className="wl-filter">
        {getButtonText()}
        <CaretDownFilled />
      </Button>
    </Dropdown>
  );
};

export default Utilization;
