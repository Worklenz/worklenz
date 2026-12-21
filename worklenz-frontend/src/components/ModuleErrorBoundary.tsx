import React, { Component, ErrorInfo, ReactNode } from 'react';
import { Button, Result } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { isChunkError, recoverChunkError } from '@/utils/chunk-recovery';

interface Props {
  children: ReactNode;
  t: TFunction;
}

interface State {
  hasError: boolean;
  error?: Error;
}

class ModuleErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    // Check if this is a module loading error
    const isModuleError = isChunkError(error);

    if (isModuleError) {
      return { hasError: true, error };
    }

    // For other errors, let them bubble up
    return { hasError: false };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Module Error Boundary caught an error:', error, errorInfo);

    recoverChunkError(error);
  }

  private handleRetry = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            minHeight: '100vh',
            padding: '20px',
          }}
        >
          <Result
            status="error"
            title={this.props.t('error.moduleLoadingTitle', { defaultValue: 'Module Loading Error' })}
            subTitle={this.props.t('error.moduleLoadingDescription', { defaultValue: 'There was an issue loading the application. Please try again.' })}
            extra={[
              <Button type="primary" key="retry" onClick={this.handleRetry} loading={false}>
                {this.props.t('error.retry', { defaultValue: 'Retry' })}
              </Button>,
              <Button key="reload" onClick={() => window.location.reload()}>
                {this.props.t('error.reloadPage', { defaultValue: 'Reload Page' })}
              </Button>,
            ]}
          />
        </div>
      );
    }

    return this.props.children;
  }
}

const TranslatedModuleErrorBoundary = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation();
  return <ModuleErrorBoundary t={t}>{children}</ModuleErrorBoundary>;
};

export default TranslatedModuleErrorBoundary;
