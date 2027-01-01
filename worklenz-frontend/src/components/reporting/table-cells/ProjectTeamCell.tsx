import { Tag } from '@/shared/antd-imports';
import React from 'react';
import { decodeHtmlEntities } from '@/utils/html-entities';

const ProjectTeamCell = ({ team }: { team: string }) => <Tag>{decodeHtmlEntities(team)}</Tag>;

export default ProjectTeamCell;
