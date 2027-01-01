import {
  fetchReportingProjects,
  setNoCategory,
  setSelectOrDeselectAllCategories,
  setSelectOrDeselectCategory,
} from '@/features/reporting/time-reports/time-reports-overview.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import {
  Button,
  Checkbox,
  Divider,
  Dropdown,
  Input,
  Space,
  CaretDownFilled,
  CheckboxChangeEvent,
} from '@/shared/antd-imports';
import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { decodeHtmlEntities } from '@/utils/html-entities';

const Categories: React.FC = () => {
  const dispatch = useAppDispatch();

  const [searchText, setSearchText] = useState('');
  const [selectAll, setSelectAll] = useState(true);
  const { t } = useTranslation('time-report');
  const [dropdownVisible, setDropdownVisible] = useState(false);
  const { categories, loadingCategories, noCategory } = useAppSelector(
    state => state.timeReportsOverviewReducer
  );

  // Calculate active filters count
  const activeFiltersCount = useMemo(() => {
    const selectedCategories = categories.filter(category => category.selected).length;
    return selectedCategories + (noCategory ? 1 : 0);
  }, [categories, noCategory]);

  // Check if all options are selected
  const isAllSelected =
    categories.length > 0 && categories.every(category => category.selected) && noCategory;
  const isNoneSelected =
    categories.length > 0 && !categories.some(category => category.selected) && !noCategory;

  const filteredItems = categories.filter(item =>
    item.name?.toLowerCase().includes(searchText.toLowerCase())
  );

  // Handle checkbox change for individual items
  const handleCheckboxChange = async (key: string, checked: boolean) => {
    await dispatch(setSelectOrDeselectCategory({ id: key, selected: checked }));
    await dispatch(fetchReportingProjects());
  };

  // Handle "Select All" checkbox change
  const handleSelectAllChange = async (e: CheckboxChangeEvent) => {
    const isChecked = e.target.checked;
    setSelectAll(isChecked);
    await dispatch(setNoCategory(isChecked));
    await dispatch(setSelectOrDeselectAllCategories(isChecked));
    await dispatch(fetchReportingProjects());
  };

  // Handle select all button click
  const handleSelectAllClick = async () => {
    const newValue = !isAllSelected;
    setSelectAll(newValue);
    await dispatch(setNoCategory(newValue));
    await dispatch(setSelectOrDeselectAllCategories(newValue));
    await dispatch(fetchReportingProjects());
  };

  // Handle clear all
  const handleClearAll = async () => {
    setSelectAll(false);
    await dispatch(setSelectOrDeselectAllCategories(false));
    await dispatch(setNoCategory(false));
    await dispatch(fetchReportingProjects({ categories: [], noCategory: false }));
  };

  const handleNoCategoryChange = async (checked: boolean) => {
    await dispatch(setNoCategory(checked));
    await dispatch(fetchReportingProjects());
  };

  const getButtonText = () => {
    if (isNoneSelected) return t('categories');
    if (isAllSelected) return t('allCategories');
    return `${t('categories')} (${activeFiltersCount})`;
  };

  return (
    <div>
      <Dropdown
        menu={undefined}
        placement="bottomLeft"
        trigger={['click']}
        popupRender={() => (
          <div className="wl-pop">
            {/* Header */}
            <div className="wl-pop-head">
              {t('searchByCategory')}
            </div>

            {/* Search */}
            <div className="wl-pop-search">
              <Input
                onClick={e => e.stopPropagation()}
                placeholder={t('searchByCategory')}
                value={searchText}
                onChange={e => setSearchText(e.target.value)}
              />
            </div>

            {/* Actions */}
            {categories.length > 0 && (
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
            )}

            {/* No Category Option */}
            <div className="wl-pop-row">
              <Checkbox
                onClick={e => e.stopPropagation()}
                checked={noCategory}
                onChange={e => handleNoCategoryChange(e.target.checked)}
              >
                <span>{t('noCategory')}</span>
              </Checkbox>
            </div>

            <div className="wl-pop-line" />

            {/* Items */}
            <div className="wl-pop-list">
              {filteredItems.length > 0 ? (
                filteredItems.map(item => (
                  <div
                    key={item.id}
                    className="wl-pop-row"
                  >
                    <Checkbox
                      onClick={e => e.stopPropagation()}
                      checked={item.selected}
                      onChange={e => handleCheckboxChange(item.id || '', e.target.checked)}
                    >
                      <span>
                        {decodeHtmlEntities(item.name)}
                      </span>
                    </Checkbox>
                  </div>
                ))
              ) : (
                <div style={{ padding: '4px 8px', fontSize: 13, color: 'var(--wl-text-2)' }}>
                  {t('noCategories')}
                </div>
              )}
            </div>
          </div>
        )}
        onOpenChange={visible => {
          setDropdownVisible(visible);
          if (!visible) {
            setSearchText('');
          }
        }}
      >
        <Button loading={loadingCategories} className="wl-filter">
          {getButtonText()}
          <CaretDownFilled />
        </Button>
      </Dropdown>
    </div>
  );
};

export default Categories;
