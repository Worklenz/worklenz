import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MessageInstance } from 'antd/es/message/interface';
import { slackApiService } from '@/api/slack/slack.api.service';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import {
  evt_integration_connect_click,
  evt_integration_connect_success,
} from '@/shared/worklenz-analytics-events';
import logger from '@/utils/errorLogger';

const POPUP_WIDTH = 600;
const POPUP_HEIGHT = 700;

/**
 * Connects the team's Slack workspace in a pop-up. Slack's callback page posts
 * the result back to this window and closes itself.
 */
export function useSlackWorkspaceConnect(messageApi: MessageInstance, onConnected: () => void) {
  const { t } = useTranslation('settings/slack-integration');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const [connecting, setConnecting] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;

  useEffect(() => () => cleanupRef.current?.(), []);

  const connect = useCallback(async () => {
    cleanupRef.current?.();
    trackMixpanelEvent(evt_integration_connect_click, { integration: 'slack' });
    setConnecting(true);
    try {
      const response = await slackApiService.getInstallUrl();
      const left = window.screen.width / 2 - POPUP_WIDTH / 2;
      const top = window.screen.height / 2 - POPUP_HEIGHT / 2;
      const authWindow = window.open(
        response.url,
        'slack-auth',
        `width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top}`
      );
      if (!authWindow) {
        messageApi.warning(
          t('connection.popupBlocked', {
            defaultValue: 'Allow pop-ups for Worklenz in your browser, then try again.',
          })
        );
        setConnecting(false);
        return;
      }

      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        window.removeEventListener('message', handleMessage);
        clearInterval(closedCheck);
        cleanupRef.current = null;
        setConnecting(false);
      };
      const handleMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const type = event.data?.type;
        if (type === 'SLACK_AUTH_SUCCESS') {
          trackMixpanelEvent(evt_integration_connect_success, { integration: 'slack' });
          messageApi.success(
            t('connection.success', { defaultValue: 'Slack workspace connected successfully!' })
          );
          finish();
          onConnectedRef.current();
        } else if (type === 'SLACK_AUTH_ERROR') {
          messageApi.error(
            t('connection.error', { defaultValue: 'Failed to connect Slack workspace' })
          );
          finish();
        } else if (type === 'SLACK_AUTH_CANCELLED') {
          messageApi.info(
            t('connection.cancelled', { defaultValue: 'Slack installation cancelled' })
          );
          finish();
        }
      };
      // The callback page may be served from another origin, so also refresh when the pop-up closes.
      const closedCheck = setInterval(() => {
        if (!authWindow.closed) return;
        finish();
        onConnectedRef.current();
      }, 1000);

      window.addEventListener('message', handleMessage);
      cleanupRef.current = finish;
    } catch (error) {
      logger.error('Failed to start Slack connection', error);
      messageApi.error(
        t('errors.initiateConnectionFailed', {
          defaultValue: 'Could not start the Slack connection.',
        })
      );
      setConnecting(false);
    }
  }, [messageApi, t, trackMixpanelEvent]);

  return { connect, connecting };
}
