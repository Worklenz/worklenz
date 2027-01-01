import React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? '').replace(/{{(\w+)}}/g, (_match, name: string) =>
        String(options?.[name] ?? '')
      ),
    i18n: { language: 'en' },
  }),
}));

vi.mock('react-chartjs-2', () => ({
  Bar: () => null,
  Doughnut: () => null,
}));

const mockProjectDetail = vi.hoisted(() => ({
  data: {
    body: {
      milestones: [],
      tasks: [
        { id: 'task-1', key: 'T-1', title: 'Draft wireframes', due_date: '2027-01-10', status: 'in_progress' },
      ],
      files: [
        { id: 'file-1', name: 'brand-guide.pdf', category: 'Design', version: 2, size_label: '1.2 MB', uploaded_at: '2026-12-20T10:00:00Z' },
      ],
    },
  },
}));

vi.mock('@/api/client-portal/portal-workflow-api', () => ({
  useGetPreviewProjectQuery: () => ({ ...mockProjectDetail, isLoading: false, isError: false, refetch: vi.fn() }),
}));

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
});

import type {
  ClientApprovalView,
  ClientChangeRequestView,
  ClientDashboardView,
  ClientProjectView,
  ClientThreadView,
} from '@/types/client-portal/v2';
import { PreviewDashboard } from './PreviewDashboard';
import { PreviewApprovals, PreviewChangeRequests, PreviewProjects } from './PreviewLists';

const project: ClientProjectView = {
  id: 'proj-1',
  name: 'Website Redesign',
  status: 'on_track',
  phase: 'Design',
  progress: 40,
  start_date: '2026-12-01',
  expected_completion: '2027-01-15',
  primary_contact: 'Alex',
  summary: 'Redesigning the marketing site',
  latest_update: null,
  shared_counts: { milestones: 2, tasks: 5, files: 3 },
  allow_uploads: true,
  open_approvals: 1,
  open_change_requests: 1,
  contact_email: 'alex@example.com',
  color: '#1890ff',
};

const awaitingApproval: ClientApprovalView = {
  id: 'app-1',
  ref_no: 'APR-1',
  project_id: 'proj-1',
  project_name: 'Website Redesign',
  title: 'Homepage Mockup v2',
  status: 'awaiting',
  revision: 1,
  linked_item: {
    type: 'file',
    name: 'mockup-v2.pdf',
    task_key: null,
    file_version: 2,
    description: null,
    available: true,
  },
  instructions: 'Review the header layout.',
  due_date: '2027-01-05',
  is_overdue: false,
  can_decide: true,
  approver_name: 'Sam',
  requested_by: 'Alex',
  requested_at: '2026-12-20T10:00:00Z',
  updated_at: '2026-12-20T10:00:00Z',
  decision: null,
};

const changeRequest: ClientChangeRequestView = {
  id: 'cr-1',
  cr_no: 'CR-1',
  project_id: 'proj-1',
  project_name: 'Website Redesign',
  title: 'Add dark mode',
  description: 'Support dark mode theme',
  notes: '',
  attachments: [],
  priority: 'medium',
  status: 'submitted',
  submitted_at: '2026-12-18T10:00:00Z',
  requester_name: 'Sam',
  updated_at: '2026-12-18T10:00:00Z',
  closed_at: null,
  estimate: { hours: 12, cost: 2400 },
  response: '',
  needs_your_reply: false,
};

const dashboard: ClientDashboardView = {
  active_projects: 1,
  pending_actions: 1,
  upcoming_milestones: [],
  needs_action: [
    {
      kind: 'approval',
      id: 'app-1',
      ref_no: 'APR-1',
      title: 'Homepage Mockup v2',
      project_name: 'Website Redesign',
      due_date: '2027-01-05',
    },
  ],
  projects: [project],
  waiting_on_others: [],
  recent_activity: [],
  unpaid_by_currency: [{ currency: 'USD', amount: 8400 }],
};

describe('PreviewDashboard capability flags', () => {
  it('hides Approve/Request changes buttons and all money when flags are false', () => {
    render(
      <PreviewDashboard
        dashboard={dashboard}
        layout={null}
        approvals={[awaitingApproval]}
        canApprove={false}
        seesBilling={false}
        firstName="Sam"
        organizationName="Acme Ltd"
        portalTitle="Studio Portal"
      />
    );

    expect(screen.getByText('Waiting on your team')).toBeInTheDocument();
    expect(screen.getAllByText('Homepage Mockup v2').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument();
    expect(screen.queryByText('Unpaid amount')).not.toBeInTheDocument();
    expect(screen.queryByText(/8,400/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Only a Client Admin can approve/i)).not.toBeInTheDocument();
  });

  it('shows decision actions and unpaid amount when flags are true', async () => {
    const onPreviewAction = vi.fn();
    render(
      <PreviewDashboard
        dashboard={dashboard}
        layout={null}
        approvals={[awaitingApproval]}
        canApprove
        seesBilling
        firstName="Sam"
        organizationName="Acme Ltd"
        portalTitle="Studio Portal"
        onPreviewAction={onPreviewAction}
      />
    );

    const approveBtn = screen.getByRole('button', { name: 'Approve' });
    const requestBtn = screen.getByRole('button', { name: 'Request changes' });
    expect(approveBtn).toBeInTheDocument();
    expect(requestBtn).toBeInTheDocument();
    expect(screen.getByText('Unpaid amount')).toBeInTheDocument();
    expect(screen.getAllByText(/8,400/)).toHaveLength(2);

    await userEvent.click(approveBtn);
    expect(onPreviewAction).toHaveBeenCalledTimes(1);
  });

  it('hides decision buttons and shows view-only state when approval can_decide is false', () => {
    const readOnlyApproval: ClientApprovalView = {
      ...awaitingApproval,
      id: 'app-2',
      can_decide: false,
      approver_name: 'Maya',
    };
    render(
      <PreviewDashboard
        dashboard={dashboard}
        layout={null}
        approvals={[readOnlyApproval]}
        canApprove
        seesBilling={false}
        firstName="Sam"
        organizationName="Acme Ltd"
        portalTitle="Studio Portal"
      />
    );

    expect(screen.getByText('Waiting on your team')).toBeInTheDocument();
    expect(screen.getByText('View only for you')).toBeInTheDocument();
    expect(screen.getAllByText('Waiting for Maya').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument();
  });

  it('shows approvals, change requests needing reply, unread messages, and unpaid invoices in Needs your decision', () => {
    const replyRequest: ClientChangeRequestView = {
      ...changeRequest,
      id: 'cr-reply',
      title: 'Clarify footer links',
      needs_your_reply: true,
    };
    const unreadThread: ClientThreadView = {
      id: 'th-1',
      ref_no: 'MSG-1',
      project_id: 'proj-1',
      project_name: 'Website Redesign',
      context: { type: 'project', label: 'Hero animation feedback', ref_id: 'proj-1' },
      unread: true,
      messages: [
        {
          id: 'm-1',
          author: 'Alex',
          side: 'internal',
          mine: false,
          visibility: 'client',
          text: 'What do you think?',
          at: '2026-12-22T09:00:00Z',
          attachments: [],
          edited: false,
          deleted: false,
          reply_to: null,
        },
      ],
    };

    const { rerender } = render(
      <PreviewDashboard
        dashboard={dashboard}
        layout={null}
        approvals={[awaitingApproval]}
        changeRequests={[replyRequest]}
        threads={[unreadThread]}
        canApprove
        seesBilling
        firstName="Sam"
      />
    );

    expect(screen.getByText('Needs your decision')).toBeInTheDocument();
    expect(screen.getByText('Clarify footer links')).toBeInTheDocument();
    expect(screen.getByText('Hero animation feedback')).toBeInTheDocument();
    expect(screen.getByText('Unpaid invoices balance')).toBeInTheDocument();
    expect(screen.getByText('Unread')).toBeInTheDocument();

    // Caught-up state when no items match.
    rerender(
      <PreviewDashboard
        dashboard={{ ...dashboard, unpaid_by_currency: [] }}
        layout={null}
        approvals={[]}
        changeRequests={[changeRequest]}
        threads={[{ ...unreadThread, unread: false }]}
        canApprove
        seesBilling={false}
        firstName="Sam"
      />
    );
    expect(screen.getByText("You're all caught up")).toBeInTheDocument();
    expect(screen.getByText('Nothing needs your decision right now.')).toBeInTheDocument();
  });
});

describe('PreviewApprovals capability flags', () => {
  it('hides decide buttons when canApprove is false even for admin role', () => {
    render(
      <PreviewApprovals
        approvals={[awaitingApproval]}
        projects={[project]}
        role="admin"
        canApprove={false}
      />
    );

    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument();
    expect(
      screen.getByText('You can view approvals here, but you do not have permission to decide them.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/Only a Client Admin can approve/i)).not.toBeInTheDocument();
  });

  it('shows decide buttons when canApprove is true even for member role', () => {
    render(
      <PreviewApprovals
        approvals={[awaitingApproval]}
        projects={[project]}
        role="member"
        canApprove
      />
    );

    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request changes' })).toBeInTheDocument();
  });

  it('shows view-only state per row when can_decide is false even if canApprove is true', () => {
    render(
      <PreviewApprovals
        approvals={[
          awaitingApproval,
          { ...awaitingApproval, id: 'app-2', ref_no: 'APR-2', title: 'Footer Mockup', can_decide: false },
        ]}
        projects={[project]}
        role="admin"
        canApprove
      />
    );

    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Request changes' })).toHaveLength(1);
    expect(screen.getByText('View only for you')).toBeInTheDocument();
  });
});

describe('PreviewChangeRequests billing flag', () => {
  it('hides Est. cost column and money when seesBilling is false', () => {
    render(
      <PreviewChangeRequests
        requests={[changeRequest]}
        projects={[project]}
        seesBilling={false}
      />
    );

    expect(screen.queryByRole('columnheader', { name: 'Est. cost' })).not.toBeInTheDocument();
    expect(screen.queryByText(/2,400/)).not.toBeInTheDocument();
    expect(screen.getByText('12 h')).toBeInTheDocument();
  });

  it('shows Est. cost column and money when seesBilling is true', () => {
    render(
      <PreviewChangeRequests
        requests={[changeRequest]}
        projects={[project]}
        seesBilling
      />
    );

    expect(screen.getByRole('columnheader', { name: 'Est. cost' })).toBeInTheDocument();
    expect(screen.getByText('$2,400')).toBeInTheDocument();
  });
});

describe('Preview phone mode', () => {
  it('renders phone home with Needs your decision and MobileProjectsList without desktop widget tiles', () => {
    const onOpenProject = vi.fn();
    const { rerender } = render(
      <PreviewDashboard
        dashboard={dashboard}
        layout={null}
        approvals={[awaitingApproval]}
        canApprove={false}
        seesBilling={false}
        firstName="Sam"
        isPhone
        onOpenProject={onOpenProject}
      />
    );

    expect(screen.getByTestId('preview-dashboard-phone')).toBeInTheDocument();
    expect(screen.getByText('Hi Sam')).toBeInTheDocument();
    expect(screen.getByText('Waiting on your team')).toBeInTheDocument();
    expect(screen.getByText('Your projects')).toBeInTheDocument();
    expect(screen.getByText('40% done')).toBeInTheDocument();
    expect(screen.getByText('2 open')).toBeInTheDocument();
    expect(screen.queryByText('Active projects')).not.toBeInTheDocument();
    expect(screen.queryByText('Pending actions')).not.toBeInTheDocument();
    expect(screen.queryByText('Unpaid amount')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();

    // Respects canApprove and seesBilling on phone home too.
    rerender(
      <PreviewDashboard
        dashboard={dashboard}
        layout={null}
        approvals={[awaitingApproval]}
        canApprove
        seesBilling
        firstName="Sam"
        isPhone
        onOpenProject={onOpenProject}
      />
    );
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByText('Unpaid invoices balance')).toBeInTheDocument();
  });

  it('renders approval cards like the client portal does on a phone: no table and no decision buttons', () => {
    render(
      <PreviewApprovals approvals={[awaitingApproval]} projects={[project]} role="admin" canApprove isPhone />
    );

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('Homepage Mockup v2')).toBeInTheDocument();
    // The portal's cards open the approval; it is decided there, never from the list.
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument();
  });

  it('renders change request cards on phone without the estimate, which the portal shows only inside the request', () => {
    render(<PreviewChangeRequests requests={[changeRequest]} projects={[project]} seesBilling isPhone />);

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('Add dark mode')).toBeInTheDocument();
    expect(screen.queryByText(/2,400/)).not.toBeInTheDocument();
  });

  it('renders project, task and file cards on phone instead of tables', async () => {
    const user = userEvent.setup();
    render(
      <PreviewProjects
        projects={[project]}
        contactId="user-1"
        openProjectId="proj-1"
        onOpenProject={vi.fn()}
        isPhone
      />
    );

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getAllByText('Website Redesign').length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole('tab', { name: 'Tasks' }));
    expect(await screen.findByText('Draft wireframes')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Files' }));
    expect(await screen.findByText('brand-guide.pdf')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('leaves out the parts this client does not get', () => {
    const hidden = { ...project, phase: null, progress: null };
    const { unmount } = render(
      <PreviewProjects
        projects={[hidden]}
        sections={{ progress: false, tasks: false, files: true }}
        contactId="user-1"
        openProjectId="proj-1"
        onOpenProject={vi.fn()}
      />
    );
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Overview', 'Files']);
    expect(screen.queryByText('Progress')).not.toBeInTheDocument();
    expect(screen.queryByText('Phase')).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    unmount();

    render(
      <PreviewDashboard
        dashboard={{ ...dashboard, projects: [hidden] }}
        sections={{ progress: false, tasks: false, files: true }}
        layout={{ widgets: [{ type: 'projects', x: 0, y: 0, w: 12, h: 8, hidden: false, settings: { cardFields: ['nextMilestone', 'sharedCounts'] } }] } as never}
        canApprove
        firstName="Sam"
      />
    );
    expect(screen.getByText('Website Redesign')).toBeInTheDocument();
    expect(screen.queryByText('Upcoming milestones')).not.toBeInTheDocument();
    expect(screen.queryByText('Next milestone')).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    // Counts only for the parts they get.
    expect(screen.getByText('Files')).toBeInTheDocument();
    expect(screen.queryByText('Tasks')).not.toBeInTheDocument();
    expect(screen.queryByText('Shared milestones / tasks / files')).not.toBeInTheDocument();
  });
});
