import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { updateTabLabels } from '@/lib/project/project-view-constants';

export const useTabLabels = (): boolean => {
  const { t, i18n } = useTranslation('project-view');

  // State to track translation loading
  const [translationsReady, setTranslationsReady] = useState(false);

  // Remove translation preloading since we're using simple load-as-you-go approach
  useEffect(() => {
    updateTabLabels();
    setTranslationsReady(true);
  }, [i18n.language]);

  // Update tab labels when language changes
  useEffect(() => {
    if (translationsReady) {
      updateTabLabels();
    }
  }, [t, translationsReady]);

  return translationsReady;
};
