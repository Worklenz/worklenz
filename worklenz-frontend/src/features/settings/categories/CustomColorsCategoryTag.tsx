import React from 'react';
import { Tag } from '@/shared/antd-imports';
import { IProjectCategory } from '@/types/project/projectCategory.types';
import { decodeHtmlEntities } from '@/utils/html-entities';

const CustomColorsCategoryTag = ({ category }: { category: IProjectCategory | null }) => {
  const bgColor = category?.color_code || '#a9a9a9';
  const decodedName = decodeHtmlEntities(category?.name);

  return (
    <Tag
      key={category?.id}
      color={bgColor}
    >
      <span style={{ fontSize: 12 }}>{decodedName}</span>
    </Tag>
  );
};

export default CustomColorsCategoryTag;
