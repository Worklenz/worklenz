import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DomainsPage } from './DomainsPage';
import { domainsApiService } from '@/api/admin-center/domains.api.service';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/components/common/WorklenzPageHeader', () => ({ default: () => null }));
vi.mock('@/utils/errorLogger', () => ({ default: { error: vi.fn() } }));
vi.mock('@/api/admin-center/domains.api.service', () => ({
  domainsApiService: {
    getDomains: vi.fn(),
    getJoinRequests: vi.fn(),
    verifyDomain: vi.fn(),
    addDomain: vi.fn(),
  },
}));

const api = vi.mocked(domainsApiService);
const domain = {
  id: 'd-1',
  domain: 'acme.com',
  status: 'PENDING',
  join_policy: 'REQUEST',
  dns_record: { name: '_worklenz-challenge.acme.com', type: 'TXT', value: 'v' },
};
const refuse = (code: string) => ({ done: false, body: { code }, message: 'ENGLISH ONLY' }) as never;

describe('DomainsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getDomains.mockResolvedValue({ done: true, body: [domain] } as never);
    api.getJoinRequests.mockResolvedValue({ done: true, body: [] } as never);
  });

  it('reloads the list after a refused verification, which can change the status', async () => {
    api.verifyDomain.mockResolvedValue(refuse('DNS_RECORD_NOT_FOUND'));
    render(<DomainsPage />, { wrapper: MemoryRouter });
    fireEvent.click(await screen.findByRole('button', { name: 'Verify' }));

    expect(await screen.findByText(/could not find the DNS record yet/)).toBeTruthy();
    await waitFor(() => expect(api.getDomains).toHaveBeenCalledTimes(2));
  });

  it('never shows the untranslated server message', async () => {
    api.addDomain.mockResolvedValue(refuse('SOMETHING_NEW'));
    render(<DomainsPage />, { wrapper: MemoryRouter });
    fireEvent.change(await screen.findByPlaceholderText('example.com'), {
      target: { value: 'acme.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add domain' }));

    expect(await screen.findByText('Something went wrong. Please try again.')).toBeTruthy();
    expect(screen.queryByText('ENGLISH ONLY')).toBeNull();
  });
});
