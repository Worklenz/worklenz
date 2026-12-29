import { describe, expect, it } from 'vitest';
import type { ClientApprovalV2, ClientChangeRequestV2, ClientDashboardV2, ClientThreadV2 } from '@/types/v2';
import { buildDecisionItems } from '../decisionItems';

const emptyDashboard: ClientDashboardV2 = {
  active_projects: 1,
  pending_actions: 0,
  upcoming_milestones: [],
  needs_action: [],
  projects: [],
};

const approval = (overrides: Partial<ClientApprovalV2>): ClientApprovalV2 => ({
  id: 'ap-1',
  ref_no: 'AP-1',
  project_id: 'p1',
  project_name: 'Alpha',
  title: 'Approval one',
  status: 'awaiting',
  revision: 1,
  linked_item: { type: 'file', name: 'File', task_key: null, file_version: 1, description: null, available: true },
  instructions: '',
  due_date: null,
  is_overdue: false,
  can_decide: true,
  requires_email_code: false,
  decision: null,
  ...overrides,
});

const changeRequest = (overrides: Partial<ClientChangeRequestV2>): ClientChangeRequestV2 => ({
  id: 'cr-1',
  cr_no: 'CR-1',
  project_id: 'p1',
  project_name: 'Alpha',
  title: 'Change request',
  description: '',
  notes: '',
  attachments: [],
  priority: 'medium',
  status: 'more_info',
  submitted_at: '2026-06-01T09:00:00Z',
  requester_name: 'Alex',
  estimate: null,
  response: '',
  needs_your_reply: true,
  ...overrides,
});

const thread = (overrides: Partial<ClientThreadV2>): ClientThreadV2 => ({
  id: 'th-1',
  project_id: 'p1',
  project_name: 'Alpha',
  context: { type: 'project', label: 'General' },
  messages: [{ id: 'm1', author: 'Team', side: 'internal', text: 'Hello', at: '2026-06-02T09:00:00Z', mentions: [] }],
  unread: true,
  ...overrides,
});

describe('buildDecisionItems', () => {
  it('orders items soonest due first, followed by undated items', () => {
    const items = buildDecisionItems({
      dashboard: { ...emptyDashboard, unpaid_by_currency: [{ currency: 'USD', amount: 500 }] },
      approvals: [
        approval({ id: 'ap-later', title: 'Later approval', due_date: '2026-06-20' }),
        approval({ id: 'ap-overdue', title: 'Overdue approval', due_date: '2026-06-01', is_overdue: true }),
        approval({ id: 'ap-soon', title: 'Soon approval', due_date: '2026-06-05' }),
        approval({ id: 'ap-done', title: 'Done approval', status: 'approved', due_date: '2026-05-01' }),
      ],
      changeRequests: [changeRequest({ id: 'cr-1', title: 'Needs info' })],
      threads: [thread({ id: 'th-1', project_id: 'p1' })],
      invoicesVisible: true,
      locale: 'en',
    });

    expect(items.map(item => item.key)).toEqual([
      'approval-ap-overdue',
      'approval-ap-soon',
      'approval-ap-later',
      'cr-cr-1',
      'thread-th-1',
      'invoices-unpaid',
    ]);
    expect(items.find(item => item.key === 'thread-th-1')?.to).toBe('/projects/p1/discussions?thread=th-1');
  });

  it('omits unpaid invoices when invoicesVisible is false or amount is zero', () => {
    const withHidden = buildDecisionItems({
      dashboard: { ...emptyDashboard, unpaid_by_currency: [{ currency: 'USD', amount: 1200 }] },
      approvals: [],
      changeRequests: [],
      threads: [],
      invoicesVisible: false,
      locale: 'en',
    });
    expect(withHidden).toEqual([]);

    const withZero = buildDecisionItems({
      dashboard: { ...emptyDashboard, unpaid_by_currency: [{ currency: 'USD', amount: 0 }] },
      approvals: [],
      changeRequests: [],
      threads: [],
      invoicesVisible: true,
      locale: 'en',
    });
    expect(withZero).toEqual([]);
  });

  it('keeps awaiting approvals for users who cannot decide, marked as not their decision', () => {
    const items = buildDecisionItems({
      dashboard: emptyDashboard,
      approvals: [approval({ id: 'ap-ro', can_decide: false, approver_name: 'Alex Chen', due_date: '2026-06-10' })],
      changeRequests: [],
      threads: [],
      invoicesVisible: false,
      locale: 'en',
    });

    expect(items).toHaveLength(1);
    expect(items[0].isTheirDecision).toBe(false);
    expect(items[0].approverName).toBe('Alex Chen');
  });

  it('links unread General threads without a project directly to /discussions?thread=:id', () => {
    const items = buildDecisionItems({
      dashboard: emptyDashboard,
      approvals: [],
      changeRequests: [],
      threads: [
        thread({
          id: 'th-general',
          project_id: null,
          project_name: null,
          context: { type: 'client', label: 'General', ref_id: null },
        }),
      ],
      invoicesVisible: false,
      locale: 'en',
    });

    expect(items).toHaveLength(1);
    expect(items[0].to).toBe('/discussions?thread=th-general');
    expect(items[0].subtitle).toBe('');
  });
});
