import { Flex, Tooltip, Typography } from '@/shared/antd-imports';
import { InfoCircleOutlined } from '@/shared/antd-imports';

// this custom table title used when the typography font weigh 500 needed
const CustomTableTitle = ({ title, tooltip }: { title: string; tooltip?: string | null }) => {
  return (
    <Flex gap={6} align="center">
      <Typography.Text style={{ fontWeight: 500, textAlign: 'center' }}>{title}</Typography.Text>
      {tooltip && (
        <Tooltip title={tooltip} trigger={'hover'}>
          <InfoCircleOutlined style={{ color: 'var(--wl-text-3)', fontSize: 12 }} />
        </Tooltip>
      )}
    </Flex>
  );
};

export default CustomTableTitle;
