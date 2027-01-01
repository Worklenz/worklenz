import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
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
import {
  setSelectOrDeselectAllProjects,
  setSelectOrDeselectProject,
} from '@/features/reporting/time-reports/time-reports-overview.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { decodeHtmlEntities } from '@/utils/html-entities';

const Projects: React.FC = () => {
  const dispatch = useAppDispatch();
  const [checkedList, setCheckedList] = useState<string[]>([]);
  const [searchText, setSearchText] = useState('');
  const [selectAll, setSelectAll] = useState(true);
  const { t } = useTranslation('time-report');
  const [dropdownVisible, setDropdownVisible] = useState(false);
  const { projects, loadingProjects } = useAppSelector(state => state.timeReportsOverviewReducer);

  // Calculate active filters count
  const activeFiltersCount = useMemo(() => {
    return projects.filter(project => project.selected).length;
  }, [projects]);

  // Check if all options are selected
  const isAllSelected = projects.length > 0 && projects.every(project => project.selected);
  const isNoneSelected = projects.length > 0 && !projects.some(project => project.selected);

  // Filter items based on search text
  const filteredItems = projects.filter(item =>
    item.name?.toLowerCase().includes(searchText.toLowerCase())
  );

  // Handle checkbox change for individual items
  const handleCheckboxChange = (key: string, checked: boolean) => {
    dispatch(setSelectOrDeselectProject({ id: key, selected: checked }));
  };

  // Handle "Select All" checkbox change
  const handleSelectAllChange = (e: CheckboxChangeEvent) => {
    const isChecked = e.target.checked;
    setSelectAll(isChecked);
    dispatch(setSelectOrDeselectAllProjects(isChecked));
  };

  // Handle select all button click
  const handleSelectAllClick = () => {
    const newValue = !isAllSelected;
    setSelectAll(newValue);
    dispatch(setSelectOrDeselectAllProjects(newValue));
  };

  // Handle clear all
  const handleClearAll = () => {
    setSelectAll(false);
    dispatch(setSelectOrDeselectAllProjects(false));
  };

  const getButtonText = () => {
    if (isNoneSelected) return t('projects');
    if (isAllSelected) return t('allProjects');
    return `${t('projects')} (${activeFiltersCount})`;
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
              {t('searchByProject')}
            </div>

            {/* Search */}
            <div className="wl-pop-search">
              <Input
                onClick={e => e.stopPropagation()}
                placeholder={t('searchByProject')}
                value={searchText}
                onChange={e => setSearchText(e.target.value)}
              />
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
              {filteredItems.map(item => (
                <div
                  key={item.id}
                  className="wl-pop-row"
                >
                  <Checkbox
                    onClick={e => e.stopPropagation()}
                    checked={item.selected}
                    onChange={e => handleCheckboxChange(item.id || '', e.target.checked)}
                  >
                    <span>{decodeHtmlEntities(item.name)}</span>
                  </Checkbox>
                </div>
              ))}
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
        <Button loading={loadingProjects} className="wl-filter">
          {getButtonText()}
          <CaretDownFilled />
        </Button>
      </Dropdown>
    </div>
  );
};

export default Projects;
