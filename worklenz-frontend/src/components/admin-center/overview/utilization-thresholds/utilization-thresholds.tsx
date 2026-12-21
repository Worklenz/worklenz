import React, { useEffect, useState } from 'react';
import { Button, Card, Col, Form, InputNumber, Row, Typography, message } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { adminCenterApiService } from '@/api/admin-center/admin-center.api.service';
import { IOrganization } from '@/types/admin-center/admin-center.types';
import logger from '@/utils/errorLogger';

interface UtilizationThresholdsProps {
  organization: IOrganization;
  refetch: () => void;
}

interface IThresholdsForm {
  min: number;
  max: number;
}

/** The band reports treat as optimal utilization: below it is under, above it is over. */
const UtilizationThresholds: React.FC<UtilizationThresholdsProps> = ({ organization, refetch }) => {
  const { t } = useTranslation('admin-center/settings');
  const [form] = Form.useForm<IThresholdsForm>();
  const [saving, setSaving] = useState(false);
  const min = Number(organization.utilization_optimal_min_threshold_percent ?? 90);
  const max = Number(organization.utilization_optimal_max_threshold_percent ?? 110);

  useEffect(() => {
    form.setFieldsValue({ min, max });
  }, [form, min, max]);

  const handleSave = async (values: IThresholdsForm) => {
    setSaving(true);
    try {
      const res = await adminCenterApiService.updateUtilizationThresholds(values.min, values.max);
      if (res.done) {
        message.success(t('saved'));
        refetch();
      }
    } catch (error) {
      logger.error('Error updating utilization thresholds', error);
      message.error(t('errorSaving'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <Typography.Title level={5} style={{ margin: 0 }}>
        {t('utilizationThresholds', { defaultValue: 'Utilization Thresholds' })}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
        {t('utilizationThresholdsDescription', {
          defaultValue:
            'Time reports show utilization below the minimum as under-utilized and above the maximum as over-utilized.',
        })}
      </Typography.Paragraph>
      <Form layout="vertical" form={form} initialValues={{ min, max }} onFinish={handleSave}>
        <Row gutter={16}>
          <Col xs={12} md={6}>
            <Form.Item
              name="min"
              label={t('utilizationMinimum', { defaultValue: 'Optimal from (%)' })}
              rules={[{ required: true }]}
            >
              <InputNumber min={0} max={1000} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item
              name="max"
              label={t('utilizationMaximum', { defaultValue: 'Optimal up to (%)' })}
              dependencies={['min']}
              rules={[
                { required: true },
                ({ getFieldValue }) => ({
                  validator: (_, value) =>
                    value === null || value === undefined || value > getFieldValue('min')
                      ? Promise.resolve()
                      : Promise.reject(
                          new Error(
                            t('utilizationMaximumTooLow', {
                              defaultValue: 'The maximum must be higher than the minimum',
                            })
                          )
                        ),
                }),
              ]}
            >
              <InputNumber min={0} max={1000} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item style={{ marginBottom: 0 }}>
          <Button type="primary" htmlType="submit" loading={saving}>
            {t('saveButton')}
          </Button>
        </Form.Item>
      </Form>
    </Card>
  );
};

export default UtilizationThresholds;
