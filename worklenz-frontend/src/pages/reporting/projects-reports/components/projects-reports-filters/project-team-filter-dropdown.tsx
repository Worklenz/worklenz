import React, { useState, useMemo } from 'react';
import {
  Button,
  Checkbox,
  Divider,
  Dropdown,
  Input,
  Space,
  CaretDownFilled,
  FilterOutlined,
  CheckboxChangeEvent,
} from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import {
  fetchProjectDataForCurrentView,
  setSelectOrDeselectAllTeams,
  setSelectOrDeselectTeam,
} from '@/features/reporting/projectReports/project-reports-slice';

interface ProjectTeamFilterDropdownProps {
  inline?: boolean;
}

const ProjectTeamFilterDropdown: React.FC<ProjectTeamFilterDropdownProps> = ({
  inline = false,
}) => {
  const dispatch = useAppDispatch();
  const [searchText, setSearchText] = useState('');
  const { t } = useTranslation('reporting-projects-filters');

  const { teams, loadingTeams } = useAppSelector(state => state.projectReportsReducer);

  // Calculate active filters count
  const activeFiltersCount = useMemo(() => {
    return teams.filter(team => team.selected).length;
  }, [teams]);

  // Check if all options are selected
  const isAllSelected = teams.length > 0 && teams.every(team => team.selected);
  const isNoneSelected = teams.length > 0 && !teams.some(team => team.selected);

  const filteredItems = teams.filter(item =>
    item.name?.toLowerCase().includes(searchText.toLowerCase())
  );

  const handleCheckboxChange = async (key: string, checked: boolean) => {
    dispatch(setSelectOrDeselectTeam({ id: key, selected: checked }));
    await dispatch(fetchProjectDataForCurrentView());
  };

  const handleSelectAllChange = async (e: CheckboxChangeEvent) => {
    const isChecked = e.target.checked;
    dispatch(setSelectOrDeselectAllTeams(isChecked));
    await dispatch(fetchProjectDataForCurrentView());
  };

  // Handle clear all
  const handleClearAll = async () => {
    dispatch(setSelectOrDeselectAllTeams(false));
    await dispatch(fetchProjectDataForCurrentView());
  };

  // Handle select all button click
  const handleSelectAllClick = async () => {
    const newValue = !isAllSelected;
    dispatch(setSelectOrDeselectAllTeams(newValue));
    await dispatch(fetchProjectDataForCurrentView());
  };

  const getButtonText = () => {
    if (isNoneSelected) return t('teams');
    if (isAllSelected) return `${t('allTeams')}`;
    return `${t('teams')} (${activeFiltersCount})`;
  };
  
const teamDropdownContent = (
  <div className="wl-pop">
    <div className="wl-pop-head">
      {t('searchByName')}
    </div>

    <div className="wl-pop-search">
      <Input
        placeholder={t('searchByName')}
        value={searchText}
        onChange={e => setSearchText(e.target.value)}
        onClick={e => e.stopPropagation()}
      />
    </div>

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

    <div className="wl-pop-list">
      {filteredItems.map(item => (
        <div
          key={item.id}
          className="wl-pop-row"
        >
          <Checkbox
            onClick={e => e.stopPropagation()}
            checked={item.selected}
            onChange={e =>
              handleCheckboxChange(item.id || '', e.target.checked)
            }
          >
            <span>
              {item.name}
            </span>
          </Checkbox>
        </div>
      ))}
    </div>
  </div>
);

  if (inline) {
    return teamDropdownContent;
  }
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
              {t('searchByName')}
            </div>

            {/* Search */}
            <div className="wl-pop-search">
              <Input
                placeholder={t('searchByName')}
                value={searchText}
                onChange={e => setSearchText(e.target.value)}
                onClick={e => e.stopPropagation()}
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
                    <span>{item.name}</span>
                  </Checkbox>
                </div>
              ))}
            </div>
          </div>
        )}
        onOpenChange={visible => {
          if (!visible) {
            setSearchText('');
          }
        }}
      >
        <Button type="default" icon={<CaretDownFilled />} iconPosition="end" loading={loadingTeams}>
          {getButtonText()}
        </Button>
      </Dropdown>
    </div>
  );
};

export default ProjectTeamFilterDropdown;
