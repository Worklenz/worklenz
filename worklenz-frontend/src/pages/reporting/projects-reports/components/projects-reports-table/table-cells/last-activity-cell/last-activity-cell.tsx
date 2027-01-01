import { Tooltip, Typography } from '@/shared/antd-imports';
import React from 'react';

const LastActivityCell = ({ activity }: { activity: string }) => {
  return (
    <Tooltip title={activity?.length > 0 && activity}>
      <Typography.Text
        style={{ cursor: 'pointer' }}
        ellipsis={{ expanded: false }}
        className="group-hover:text-[#1f65e0]"
      >
        {activity ? activity : '-'}
      </Typography.Text>
    </Tooltip>
  );
};

export default LastActivityCell;
