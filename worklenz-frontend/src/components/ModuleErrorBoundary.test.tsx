import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ModuleErrorBoundary from './ModuleErrorBoundary';
import * as recovery from '@/utils/chunk-recovery';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, options: { defaultValue: string }) => options.defaultValue }),
}));
vi.mock('@/shared/antd-imports', () => ({
  Button: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
  Result: ({ title, subTitle, extra }: { title: React.ReactNode; subTitle: React.ReactNode; extra: React.ReactNode }) => (
    <div><h1>{title}</h1><p>{subTitle}</p>{extra}</div>
  ),
}));

describe('ModuleErrorBoundary', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows manual recovery when automatic recovery is blocked', () => {
    vi.spyOn(recovery, 'recoverChunkError').mockReturnValue(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const FailedChunk = (): React.ReactNode => { throw new Error('Loading chunk 12 failed'); };

    render(<ModuleErrorBoundary><FailedChunk /></ModuleErrorBoundary>);

    expect(screen.getByText('Module Loading Error')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload Page' })).toBeTruthy();
    expect(recovery.recoverChunkError).toHaveBeenCalled();
  });
});
