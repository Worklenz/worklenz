import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DomainsPage } from './DomainsPage';
import { domainsApiService } from '@/api/admin-center/domains.api.service';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; team?: string }) =>
      (options?.defaultValue ?? key).replace('{{team}}', options?.team ?? ''),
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
    approveJoinRequest: vi.fn(),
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

  it('approves into the team it named, and reloads when that team is no longer current', async () => {
    const request = { id: 'r-1', email: 'col@acme.com', name: 'Col', created_at: '2026-01-01', email_verified: true };
    api.getJoinRequests.mockResolvedValue({
      done: true,
      body: [{ ...request, target_team_id: 't-1', target_team_name: 'Design' }],
    } as never);
    api.approveJoinRequest.mockResolvedValue(refuse('TEAM_CHANGED'));
    render(<DomainsPage />, { wrapper: MemoryRouter });

    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/invitation to join Design\./)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' }).at(-1)!);

    expect(await screen.findByText(/Your current team has changed/)).toBeTruthy();
    expect(api.approveJoinRequest).toHaveBeenCalledWith('r-1', 't-1');
    await waitFor(() => expect(api.getJoinRequests).toHaveBeenCalledTimes(2));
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
