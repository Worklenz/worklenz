import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILocalSession } from '@/types/auth/local-session.types';
import { ReadOnlyAccessBanner } from './ReadOnlyAccessBanner';

const { mockGetCurrentSession } = vi.hoisted(() => ({
  mockGetCurrentSession: vi.fn<() => ILocalSession | null>(),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: mockGetCurrentSession,
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? _key,
  }),
}));

describe('ReadOnlyAccessBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when is_read_only is falsy', () => {
    mockGetCurrentSession.mockReturnValue({ is_read_only: false });
    const { container } = render(<ReadOnlyAccessBanner />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the read-only banner when is_read_only is true', () => {
    mockGetCurrentSession.mockReturnValue({ is_read_only: true });
    render(<ReadOnlyAccessBanner />);
    expect(screen.getByText('Your access is read-only — ask your admin')).toBeInTheDocument();
  });
});
