import { useMemo } from 'react';
import type { ProgressProps } from 'antd';

type WorkloadStatus = 'available' | 'normal' | 'fully-allocated' | 'overallocated';

interface UseProgressStylesProps {
  percent: number;
  status: WorkloadStatus;
  size?: 'small' | 'default';
  showInfo?: boolean;
}

export const useProgressStyles = ({
  percent,
  status,
  size = 'small',
  showInfo = false
}: UseProgressStylesProps): ProgressProps => {
  const getStatusColor = useMemo(() => {
    switch (status) {
      case 'available': return '#2b9a66'; // Green
      case 'normal': return '#1f65e0'; // Blue  
      case 'fully-allocated': return '#e09a17'; // Orange
      case 'overallocated': return '#dc3e42'; // Red
      default: return '#d9dce3'; // Gray
    }
  }, [status]);

  const progressProps = useMemo((): ProgressProps => {
    const safePercent = Math.min(Math.max(percent, 0), 100);
    
    return {
      percent: safePercent,
      size,
      strokeColor: getStatusColor,
      showInfo,
      status: status === 'overallocated' ? 'exception' : undefined,
      // Use trailColor for better contrast in dark mode
      trailColor: 'rgba(0, 0, 0, 0.06)',
    };
  }, [percent, size, getStatusColor, showInfo, status]);

  return progressProps;
};

// Hook for workload-specific progress styling
export const useWorkloadProgress = (utilizationPercent: number) => {
  const status: WorkloadStatus = useMemo(() => {
    if (utilizationPercent > 100) return 'overallocated';
    if (utilizationPercent === 100) return 'fully-allocated';
    if (utilizationPercent >= 75) return 'normal';
    return 'available';
  }, [utilizationPercent]);

  return useProgressStyles({
    percent: utilizationPercent,
    status,
  });
};

// Theme-aware progress colors
export const getThemeAwareProgressColors = (isDarkMode: boolean) => {
  return {
    available: isDarkMode ? '#46b37f' : '#2b9a66',
    normal: isDarkMode ? '#5693f5' : '#1f65e0',
    'fully-allocated': isDarkMode ? '#ffec3d' : '#e09a17',
    overallocated: isDarkMode ? '#ee7c80' : '#dc3e42',
    default: isDarkMode ? '#3b3f4b' : '#d9dce3',
  };
};