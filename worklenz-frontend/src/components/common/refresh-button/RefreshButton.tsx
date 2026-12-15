import { Button, SyncOutlined, Tooltip } from '@/shared/antd-imports';
import type { ButtonProps } from 'antd';

interface RefreshButtonProps
  extends Pick<ButtonProps, 'onClick' | 'size' | 'disabled' | 'className' | 'style'> {
  /** Translated text used as the tooltip and the accessible name. */
  label: string;
  /** Spins the icon while data is being fetched. */
  isRefreshing?: boolean;
}

/** The standard "refresh this view" button, as used in the project view header. */
const RefreshButton = ({ label, isRefreshing = false, ...buttonProps }: RefreshButtonProps) => (
  <Tooltip title={label}>
    <Button
      {...buttonProps}
      shape="circle"
      icon={<SyncOutlined spin={isRefreshing} />}
      aria-label={label}
    />
  </Tooltip>
);

export default RefreshButton;
