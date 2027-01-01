import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { consentManager } from '../utils/consentManager';
import { Button } from '@/shared/antd-imports';

/**
 * Cookie Consent Banner Component
 * Displays GDPR-compliant cookie consent banner for EEA/UK/CH users
 *
 * A small card in the corner, so the page behind it stays readable and usable.
 */
function CookieConsentBanner() {
  const { t } = useTranslation('common');
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    // Check if consent banner should be shown
    const needsConsent = consentManager.needsConsent();
    setIsVisible(needsConsent);
  }, []);

  const handleAccept = useCallback(() => {
    consentManager.acceptAll();
    setIsVisible(false);
  }, []);

  const handleReject = useCallback(() => {
    consentManager.rejectAll();
    setIsVisible(false);
  }, []);

  if (!isVisible) return null;

  return (
    <div
      className="wl-cookie-card"
      role="dialog"
      aria-labelledby="cookie-consent-title"
      aria-describedby="cookie-consent-description"
    >
      <h3 id="cookie-consent-title">{t('consent.title', { defaultValue: 'Cookie Preferences' })}</h3>
      <p id="cookie-consent-description">
        {t('consent.description', {
          defaultValue:
            'We use analytics cookies to understand how you use our application and improve your experience. You can choose to accept or decline these cookies.',
        })}{' '}
        <a href="https://worklenz.com/privacy/" target="_blank" rel="noopener noreferrer">
          {t('consent.learnMore', { defaultValue: 'Learn more about our privacy policy' })}
        </a>
      </p>
      <div className="wl-cookie-actions">
        <Button
          onClick={handleReject}
          aria-label={t('consent.reject', { defaultValue: 'Reject analytics cookies' })}
        >
          {t('consent.rejectButton', { defaultValue: 'Reject All' })}
        </Button>
        <Button
          type="primary"
          onClick={handleAccept}
          aria-label={t('consent.accept', { defaultValue: 'Accept analytics cookies' })}
        >
          {t('consent.acceptButton', { defaultValue: 'Accept All' })}
        </Button>
      </div>
    </div>
  );
}

export default CookieConsentBanner;
