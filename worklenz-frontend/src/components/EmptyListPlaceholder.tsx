import React from 'react';
import { useTranslation } from 'react-i18next';
import { Empty, InboxOutlined } from '@/shared/antd-imports';

type EmptyListPlaceholderProps = {
  imageSrc?: string;
  imageHeight?: number;
  text?: string;
  textKey?: string;
  i18nNs?: string;
  action?: React.ReactNode;
};

const EmptyListPlaceholder = ({
  imageSrc,
  imageHeight = 60,
  text,
  textKey,
  i18nNs = 'task-list-table',
  action,
}: EmptyListPlaceholderProps) => {
  const { t } = useTranslation(i18nNs);
  const description = textKey ? t(textKey) : text;
  return (
    <Empty
      image={
        imageSrc ?? (
          <span className="wl-empty-icon" style={{ marginBottom: 0 }} aria-hidden>
            <InboxOutlined />
          </span>
        )
      }
      styles={imageSrc ? { image: { height: imageHeight } } : undefined}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        marginBlock: 24,
      }}
      description={description}
    >
      {action}
    </Empty>
  );
};

export default EmptyListPlaceholder;
