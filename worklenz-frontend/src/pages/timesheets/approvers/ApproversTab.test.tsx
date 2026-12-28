import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';

vi.mock('@/api/api-client', () => ({
  getCsrfToken: () => 'token',
  ensureCsrfToken: async () => 'token',
}));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

import { ApproversTab } from './ApproversTab';
import { failing, renderTimesheets, stubTimesheetApi } from '@/features/timesheets/test-support';
import type { IApproverList, IApproverMember } from '@/types/timesheets/timesheets.types';

const person = (id: string, name: string) => ({ id, name, avatarUrl: null });
const lee = person('u-lee', 'Lee Lead');
const olga = person('u-olga', 'Olga Optional');
const sam = person('u-sam', 'Sam Member');
const owner = person('u-owner', 'Olive Owner');

const member = (overrides: Partial<IApproverMember> = {}): IApproverMember => ({
  user: person('u-mia', 'Mia Member'),
  mandatory: [lee],
  fallback: [],
  optional: [olga],
  candidateIds: ['u-sam'],
  ...overrides,
});

const list = (overrides: Partial<IApproverList> = {}): IApproverList => ({
  max: 3,
  people: [sam],
  members: [member()],
  ...overrides,
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Serves `state.list`; writes are recorded and answered by `write`. */
function stub(state: { list: IApproverList }, write?: () => Response) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  stubTimesheetApi({
    approvers: async request => {
      if (request.method === 'GET') return json(200, { done: true, body: state.list });
      writes.push({
        method: request.method,
        path: new URL(request.url).pathname.split('/approvers')[1],
        body: request.method === 'POST' ? await request.clone().json() : null,
      });
      return write ? write() : json(200, { done: true, body: { changed: true } });
    },
  });
  return writes;
}

const rowOf = async (name: string) =>
  within(await screen.findByRole('list', { name: `Approvers for ${name}` }));

describe('ApproversTab', () => {
  it('marks Team Leads and the fallback as fixed, and only optional approvers as removable', async () => {
    stub({
      list: list({
        members: [
          member(),
          member({ user: sam, mandatory: [], fallback: [owner], optional: [], candidateIds: [] }),
        ],
      }),
    });
    await renderTimesheets(<ApproversTab />);
    const mia = await rowOf('Mia Member');
    expect(mia.getByText('Lee Lead').closest('li')).toHaveTextContent('Team Lead');
    expect(mia.getByText('Olga Optional').closest('li')).toHaveTextContent('Optional');
    expect(mia.getAllByRole('button')).toHaveLength(1);
    const other = await rowOf('Sam Member');
    expect(other.getByText('Olive Owner').closest('li')).toHaveTextContent('Fallback');
    expect(other.queryByRole('button')).not.toBeInTheDocument();
  });

  it('adds an approver and reloads the list', async () => {
    const state = { list: list() };
    const writes = stub(state);
    await renderTimesheets(<ApproversTab />);
    await rowOf('Mia Member');
    state.list = list({
      people: [],
      members: [member({ optional: [olga, sam], candidateIds: [] })],
    });
    await userEvent.click(screen.getByRole('combobox', { name: 'Add approver for Mia Member' }));
    await userEvent.click(await screen.findByTitle('Sam Member'));
    await waitFor(() =>
      expect(writes).toEqual([
        { method: 'POST', path: '/u-mia', body: { approverUserId: 'u-sam' } },
      ])
    );
    expect(await (await rowOf('Mia Member')).findByText('Sam Member')).toBeInTheDocument();
  });

  it('removes an optional approver', async () => {
    const state = { list: list() };
    const writes = stub(state);
    await renderTimesheets(<ApproversTab />);
    await rowOf('Mia Member');
    state.list = list({ members: [member({ optional: [] })] });
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove Olga Optional as an approver for Mia Member' })
    );
    await waitFor(() => expect(screen.queryByText('Olga Optional')).not.toBeInTheDocument());
    expect(writes).toEqual([{ method: 'DELETE', path: '/u-mia/u-olga', body: null }]);
  });

  it('shows the hint instead of the add list at the maximum', async () => {
    stub({ list: list({ max: 1 }) });
    await renderTimesheets(<ApproversTab />);
    await rowOf('Mia Member');
    expect(screen.getByText('Max 1 optional')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('says so when a member is over a lowered maximum', async () => {
    stub({ list: list({ max: 1, members: [member({ optional: [olga, sam] })] }) });
    await renderTimesheets(<ApproversTab />);
    await rowOf('Mia Member');
    expect(screen.getByText('2 of 1, over the new limit')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('says why a change was refused', async () => {
    stub({ list: list() }, () =>
      json(422, { done: false, body: { code: 'MAX_OPTIONAL_APPROVERS' } })
    );
    await renderTimesheets(<ApproversTab />);
    await rowOf('Mia Member');
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove Olga Optional as an approver for Mia Member' })
    );
    expect(
      await screen.findByText(
        'Mia Member: This member already has the most optional approvers allowed.'
      )
    ).toBeInTheDocument();
  });

  it('has an empty state', async () => {
    stub({ list: list({ members: [], people: [] }) });
    await renderTimesheets(<ApproversTab />);
    expect(await screen.findByText('There are no members for you to manage.')).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    stub({ list: list() });
    const { container } = await renderTimesheets(<ApproversTab />);
    await rowOf('Mia Member');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows an error with a retry, without accessibility violations', async () => {
    stubTimesheetApi({ approvers: failing });
    const { container } = await renderTimesheets(<ApproversTab />);
    expect(await screen.findByText('Could not load approvers')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});
