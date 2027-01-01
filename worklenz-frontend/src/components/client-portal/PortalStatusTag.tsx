import { Tag } from '@/shared/antd-imports';
import React from 'react';
import type { CSSProperties } from 'react';
import { useAppSelector } from '@/hooks/useAppSelector';
import { RootState } from '@/app/store';

export type PortalStatusType = 'active' | 'invited' | 'not_invited' | 'expired' | 'disabled';

interface PortalStatusTagProps {
  status: PortalStatusType | string;
  label: string;
  /** Prefixes the label with a small dot in the status color. */
  showDot?: boolean;
}

interface StatusColorSet {
  backgroundColor: string;
  borderColor: string;
  color: string;
}

/** Matches Ant Design preset Tag colors in light mode; dark variants keep the same hue family with readable contrast. */
const PORTAL_STATUS_COLORS: Record<
  PortalStatusType,
  { light: StatusColorSet; dark: StatusColorSet }
> = {
  active: {
    light: { backgroundColor: '#edf8f2', borderColor: '#b5e0cb', color: '#218358' },
    dark: { backgroundColor: '#0f1b0f', borderColor: '#274916', color: '#46b37f' },
  },
  expired: {
    light: { backgroundColor: '#fff0f0', borderColor: '#fad4d5', color: '#c62a2f' },
    dark: { backgroundColor: '#1f0f0f', borderColor: '#58181c', color: '#ee7c80' },
  },
  // An admin turned this company user off. Shares the red family with Expired (both need action),
  // the label tells them apart.
  disabled: {
    light: { backgroundColor: '#fff0f0', borderColor: '#fad4d5', color: '#c62a2f' },
    dark: { backgroundColor: '#1f0f0f', borderColor: '#58181c', color: '#ee7c80' },
  },
  invited: {
    light: { backgroundColor: '#fdf4e7', borderColor: '#ffd591', color: '#c7620f' },
    dark: { backgroundColor: '#2b2111', borderColor: '#594214', color: '#edb041' },
  },
  not_invited: {
    light: {
      backgroundColor: '#f9fafb',
      borderColor: '#d9dce3',
      color: 'rgba(0, 0, 0, 0.65)',
    },
    dark: {
      backgroundColor: 'rgba(255, 255, 255, 0.08)',
      borderColor: '#3b3f4b',
      color: 'rgba(255, 255, 255, 0.65)',
    },
  },
};

const getPortalStatusTagStyle = (
  status: PortalStatusType | string,
  isDarkMode: boolean
): CSSProperties => {
  const palette =
    PORTAL_STATUS_COLORS[status as PortalStatusType] ?? PORTAL_STATUS_COLORS.not_invited;
  const colors = isDarkMode ? palette.dark : palette.light;

  return {
    textTransform: 'capitalize',
    margin: 0,
    borderWidth: 1,
    borderStyle: 'solid',
    ...colors,
  };
};

export const PortalStatusTag: React.FC<PortalStatusTagProps> = ({
  status,
  label,
  showDot = false,
}) => {
  const themeMode = useAppSelector((state: RootState) => state.themeReducer.mode);
  const isDarkMode = themeMode === 'dark';

  return (
    <Tag style={getPortalStatusTagStyle(status, isDarkMode)}>
      {showDot && (
        <span
          aria-hidden="true"
          style={{
            display: 'inline-block',
            width: 6,
            height: 6,
            marginInlineEnd: 6,
            verticalAlign: 'middle',
            borderRadius: '50%',
            backgroundColor: 'currentColor',
          }}
        />
      )}
      {label}
    </Tag>
  );
};

export default PortalStatusTag;
