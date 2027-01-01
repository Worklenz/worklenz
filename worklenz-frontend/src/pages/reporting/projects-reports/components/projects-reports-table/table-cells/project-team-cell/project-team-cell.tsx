import { Tag } from '@/shared/antd-imports';
import React from 'react';

const ProjectTeamCell = ({ team }: { team: string }) => {
  return (
    <Tag>
      {team}
    </Tag>
  );
};

export default ProjectTeamCell;
