import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Checkbox,
  Divider,
  Dropdown,
  Input,
  Space,
  CaretDownFilled,
  Typography,
} from '@/shared/antd-imports';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { setSelectOrDeselectAllDepartments, setSelectOrDeselectDepartment } from '@/features/reporting/time-reports/time-reports-overview.slice';

interface DepartmentProps {
  disabled?: boolean;
}

const NO_DEPARTMENT_FILTER_ID = '__no_department__';

const Department: React.FC<DepartmentProps> = ({ disabled = false }) => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation('time-report');
  const { departments, loadingDepartments } = useAppSelector(state => state.timeReportsOverviewReducer);
  const [searchText, setSearchText] = useState('');

  const selectedCount = useMemo(() => departments.filter(d => d.selected).length, [departments]);
  const allSelected = departments.length > 0 && selectedCount === departments.length;
  const noneSelected = departments.length > 0 && selectedCount === 0;
  const noDepartmentLabel = t('noDepartmentOption', { defaultValue: 'No Department' });
  const filteredDepartments = useMemo(
    () =>
      departments.filter(d => {
        const filterText = searchText.toLowerCase();
        const label = d.id === NO_DEPARTMENT_FILTER_ID ? noDepartmentLabel : d.name;
        return label?.toLowerCase().includes(filterText);
      }),
    [departments, searchText, noDepartmentLabel]
  );


  return (
    <Dropdown
      menu={undefined}
      placement="bottomLeft"
      trigger={['click']}
      popupRender={() => (
        <div
          className="wl-pop" style={{ width: 300 }}
        >
          <div className="wl-pop-head">
            {t('departmentFilterLabel', { defaultValue: 'Department' })}
          </div>
          <div className="wl-pop-search">
            <Input
              onClick={e => e.stopPropagation()}
              placeholder={t('searchByDepartment', { defaultValue: 'Search department' })}
              value={searchText}
              onChange={e => setSearchText(e.target.value)}
            />
          </div>
          <div className="wl-pop-actions">
            <Space size="small">
              <Button
                type="link"
                size="small"
                onClick={() => dispatch(setSelectOrDeselectAllDepartments(true))}
                disabled={allSelected}
              >
                {t('selectAll', { defaultValue: 'Select All' })}
              </Button>
              <Divider type="vertical" style={{ margin: '0 2px' }} />
              <Button
                type="link"
                size="small"
                onClick={() => dispatch(setSelectOrDeselectAllDepartments(false))}
                disabled={noneSelected}
              >
                {t('clearAll', { defaultValue: 'Clear All' })}
              </Button>
            </Space>
          </div>
          <div className="wl-pop-line" />
          <div className="wl-pop-list">
            {filteredDepartments.length === 0 ? (
              <Typography.Text style={{ fontSize: '11px', color: 'var(--wl-text-2)', padding: '4px 8px', display: 'block' }}>
                {t('noDepartments', { defaultValue: 'No departments found' })}
              </Typography.Text>
            ) : (
              filteredDepartments.map(department => (
                <div key={department.id} className="wl-pop-row">
                  <Checkbox
                    onClick={e => e.stopPropagation()}
                    checked={department.selected}
                    onChange={e => dispatch(setSelectOrDeselectDepartment({ id: department.id!, selected: e.target.checked }))}
                  >
                    <span>
                      {department.id === NO_DEPARTMENT_FILTER_ID ? noDepartmentLabel : department.name}
                    </span>
                  </Checkbox>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    >
      <Button
        loading={loadingDepartments}
        disabled={disabled || loadingDepartments}
        className="wl-filter"
      >
        {`${t('departmentFilterLabel', { defaultValue: 'Department' })} (${selectedCount})`}
        {!loadingDepartments && <CaretDownFilled />}
      </Button>
    </Dropdown>
  );
};

export default Department;
