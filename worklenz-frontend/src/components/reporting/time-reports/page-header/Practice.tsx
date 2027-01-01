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
import { setSelectOrDeselectAllPractices, setSelectOrDeselectPractice } from '@/features/reporting/time-reports/time-reports-overview.slice';

interface PracticeProps {
  disabled?: boolean;
}

const NO_PRACTICE_FILTER_ID = '__no_practice__';

const Practice: React.FC<PracticeProps> = ({ disabled = false }) => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation('time-report');
  const { practices, loadingPractices } = useAppSelector(state => state.timeReportsOverviewReducer);
  const [searchText, setSearchText] = useState('');

  const selectedCount = useMemo(() => practices.filter(p => p.selected).length, [practices]);
  const allSelected = practices.length > 0 && selectedCount === practices.length;
  const noneSelected = practices.length > 0 && selectedCount === 0;
  const noPracticeLabel = t('noPracticeOption', { defaultValue: 'No Practice' });
  const filteredPractices = useMemo(
    () =>
      practices.filter(p => {
        const filterText = searchText.toLowerCase();
        const label = p.id === NO_PRACTICE_FILTER_ID ? noPracticeLabel : p.name;
        return label?.toLowerCase().includes(filterText);
      }),
    [practices, searchText, noPracticeLabel]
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
            {t('practiceFilterLabel', { defaultValue: 'Practice' })}
          </div>
          <div className="wl-pop-search">
            <Input
              onClick={e => e.stopPropagation()}
              placeholder={t('searchByPractice', { defaultValue: 'Search practice' })}
              value={searchText}
              onChange={e => setSearchText(e.target.value)}
            />
          </div>
          <div className="wl-pop-actions">
            <Space size="small">
              <Button
                type="link"
                size="small"
                onClick={() => dispatch(setSelectOrDeselectAllPractices(true))}
                disabled={allSelected}
              >
                {t('selectAll', { defaultValue: 'Select All' })}
              </Button>
              <Divider type="vertical" style={{ margin: '0 2px' }} />
              <Button
                type="link"
                size="small"
                onClick={() => dispatch(setSelectOrDeselectAllPractices(false))}
                disabled={noneSelected}
              >
                {t('clearAll', { defaultValue: 'Clear All' })}
              </Button>
            </Space>
          </div>
          <div className="wl-pop-line" />
          <div className="wl-pop-list">
            {filteredPractices.length === 0 ? (
              <Typography.Text style={{ fontSize: '11px', color: 'var(--wl-text-2)', padding: '4px 8px', display: 'block' }}>
                {t('noPractices', { defaultValue: 'No practices found' })}
              </Typography.Text>
            ) : (
              filteredPractices.map(practice => (
                <div key={practice.id} className="wl-pop-row">
                  <Checkbox
                    onClick={e => e.stopPropagation()}
                    checked={practice.selected}
                    onChange={e => dispatch(setSelectOrDeselectPractice({ id: practice.id!, selected: e.target.checked }))}
                  >
                    <span>
                      {practice.id === NO_PRACTICE_FILTER_ID ? noPracticeLabel : practice.name}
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
        loading={loadingPractices}
        disabled={disabled || loadingPractices}
        className="wl-filter"
      >
        {`${t('practiceFilterLabel', { defaultValue: 'Practice' })} (${selectedCount})`}
        {!loadingPractices && <CaretDownFilled />}
      </Button>
    </Dropdown>
  );
};

export default Practice;
