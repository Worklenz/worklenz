import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button } from '@/shared/antd-imports';

interface BoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
}

class Boundary extends Component<BoundaryProps, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error('Failed to load the Integration Center:', error);
  }

  render() {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

export function IntegrationCenterErrorBoundary({ children }: { children: ReactNode }) {
  const { t } = useTranslation('project-integrations');
  return (
    <Boundary
      fallback={
        <Alert
          type="error"
          showIcon
          message={t('center.loadError', {
            defaultValue:
              'The Integration Center could not be loaded. Reload the page to try again.',
          })}
          action={
            // A failed lazy import stays cached, so only a page reload retries it.
            <Button size="small" onClick={() => window.location.reload()}>
              {t('center.reloadPage', { defaultValue: 'Reload page' })}
            </Button>
          }
        />
      }
    >
      {children}
    </Boundary>
  );
}
