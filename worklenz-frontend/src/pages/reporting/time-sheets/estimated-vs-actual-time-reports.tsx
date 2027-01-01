import { Card, Flex, Segmented } from '@/shared/antd-imports';
import TimeReportPageHeader from '@/components/reporting/time-reports/page-header/TimeReportPageHeader';
import EstimatedVsActualTimeSheet, {
  EstimatedVsActualTimeSheetRef,
} from '@/components/reporting/time-reports/sheets/EstimatedVsActualTimeSheet';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import TimeReportingRightHeader from './components/time-reporting-right-header/TimeReportingRightHeader';
import { useState, useRef } from 'react';

const EstimatedVsActualTimeReports = () => {
  const { t } = useTranslation('time-report');
  const [type, setType] = useState('WORKING_DAYS');
  const chartRef = useRef<EstimatedVsActualTimeSheetRef>(null);

  useDocumentTitle('Reporting - Allocation');

  const handleExport = (type: string) => {
    if (type === 'png') {
      chartRef.current?.exportChart();
    }
  };

  return (
    <Flex vertical>
      <TimeReportingRightHeader
        title={t('estimatedVsActual')}
        exportType={[{ key: 'png', label: 'PNG' }]}
        export={handleExport}
      />

      <Flex justify="space-between" wrap="wrap" gap={12} style={{ marginBottom: 16 }}>
        <TimeReportPageHeader />
        <Segmented
          options={[
            {
              label: t('workingDays'),
              value: 'WORKING_DAYS',
            },
            {
              label: t('manDays'),
              value: 'MAN_DAYS',
            },
          ]}
          onChange={value => setType(value)}
        />
      </Flex>

      <Card>
        <EstimatedVsActualTimeSheet type={type} ref={chartRef} />
      </Card>
    </Flex>
  );
};

export default EstimatedVsActualTimeReports;
