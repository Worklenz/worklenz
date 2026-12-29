import { useCallback } from 'react';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import logger from '@/utils/errorLogger';

/** trackMixpanelEvent that can never fail the action it reports. Payloads carry no names or ids. */
export function useTimesheetTracking() {
  const { trackMixpanelEvent } = useMixpanelTracking();
  return useCallback(
    (event: string, properties?: Record<string, string | boolean>) => {
      try {
        trackMixpanelEvent(event, properties);
      } catch (error) {
        logger.error('Error tracking a timesheet event', error);
      }
    },
    [trackMixpanelEvent]
  );
}
