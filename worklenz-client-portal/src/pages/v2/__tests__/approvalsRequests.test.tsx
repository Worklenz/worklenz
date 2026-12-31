import { describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderPortal } from '@/test/renderPortal';
import { setScenario } from '@/test/fakeApi/scenario';
import { clearApprovalDraft, clearStepUpDrafts, readApprovalDraft, saveApprovalDraft } from '@/utils/approvalDraft';
import { STEP_UP_REQUIRED_EVENT } from '@/utils/stepUp';
import ApprovalsPage from '../ApprovalsPage';
import ChangeRequestsPage from '../ChangeRequestsPage';

const approval = (id: string, scenario = {}) =>
  renderPortal(<ApprovalsPage />, { path: '/approvals/:id', route: `/approvals/${id}`, scenario });
const changeRequest = (id: string, scenario = {}) =>
  renderPortal(<ChangeRequestsPage />, { path: '/change-requests/:id', route: `/change-requests/${id}`, scenario });

describe('Approvals list', () => {
  it('splits awaiting from completed and shows Review to the person who can decide', async () => {
    renderPortal(<ApprovalsPage />, { path: '/approvals', route: '/approvals' });
    expect(await screen.findByText('Approve homepage wireframe v3')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Actions for Approve homepage wireframe v3/ }));
    expect(await screen.findByText('Review')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('radio', { name: /Completed/ }));
    expect(await screen.findByText('Approve Brand Guidelines v2')).toBeInTheDocument();
  });

  it('explains the role limit to a Client Member', async () => {
    renderPortal(<ApprovalsPage />, { path: '/approvals', route: '/approvals', scenario: { userId: 'u-jamie' } });
    expect(await screen.findByText(/As a Client Member you can see approvals, but you do not have permission to decide them/)).toBeInTheDocument();
  });
});

describe('Approval detail', () => {
  it('records one decision when Approve is clicked twice quickly', async () => {
    approval('ap123');
    const button = await screen.findByRole('button', { name: /Approve$/ });
    await userEvent.dblClick(button);
    expect(await screen.findByText(/Approved by Alex Chen/)).toBeInTheDocument();
    // The history gains exactly one "Approved" entry
    expect(screen.getAllByText(/Approved \(Homepage Wireframe\.fig v3\)/)).toHaveLength(1);
  });

  it('asks once before recording "Request changes" without a comment', async () => {
    approval('ap123');
    await userEvent.click(await screen.findByRole('button', { name: 'Request changes' }));
    expect(await screen.findByText(/Tell your team what to change/)).toBeInTheDocument();
    expect(screen.queryByText(/Changes requested by/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Request changes without a comment' }));
    expect(await screen.findByText(/Changes requested by Alex Chen/)).toBeInTheDocument();
  });

  it('disables the decision for a Client Member and says why', async () => {
    approval('ap123', { userId: 'u-jamie' });
    expect(await screen.findByText(/As a Client Member you can view this approval but not decide it/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Approve$/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Request changes' })).toBeDisabled();
  });

  it('disables the decision for a Viewer', async () => {
    approval('ap123', { userId: 'u-sam' });
    expect(await screen.findByText(/As a Client Viewer you can view this approval but not decide it/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Approve$/ })).toBeDisabled();
  });

  it('marks a hidden linked file as no longer shared and keeps the approval readable', async () => {
    approval('ap123', { hiddenIds: ['f2'] });
    expect(await screen.findByText('No longer shared')).toBeInTheDocument();
    expect(screen.getAllByText('Approve homepage wireframe v3').length).toBeGreaterThan(0);
  });

  it('asks someone from a shared link for an email code before the decision', async () => {
    approval('ap123', { authMethod: 'link', emailCodeApprovalIds: ['ap123'] });
    expect(await screen.findByText(/Your team asks for an email code/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve$/ })).not.toBeInTheDocument();
    const listener = vi.fn();
    window.addEventListener(STEP_UP_REQUIRED_EVENT, listener);
    await userEvent.click(screen.getByRole('button', { name: 'Continue with an email code' }));
    window.removeEventListener(STEP_UP_REQUIRED_EVENT, listener);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps the comment when the code is turned on while the person is writing', async () => {
    const { store } = approval('ap123', { authMethod: 'link' });
    await screen.findByRole('button', { name: /Approve$/ });
    const context = { userId: store.getState().auth.user!.id, approvalId: 'ap123', revision: 1 };
    saveApprovalDraft({ ...context, comment: '<p>Typed before</p>' });
    cleanup();

    approval('ap123', { authMethod: 'link' });
    expect(await screen.findByText('Typed before')).toBeInTheDocument();
    clearApprovalDraft();
    setScenario({ emailCodeApprovalIds: ['ap123'] });
    await userEvent.click(screen.getByRole('button', { name: /Approve$/ }));
    await waitFor(() => expect(readApprovalDraft(context)).toContain('Typed before'));
    expect(readApprovalDraft({ ...context, userId: 'someone-else' })).toBe('');
    expect(readApprovalDraft({ ...context, revision: 2 })).toBe('');
    clearStepUpDrafts();
    expect(readApprovalDraft(context)).toBe('');
  });

  it('does not keep a comment when the refusal arrives after the approval was closed', async () => {
    const { store } = approval('ap123', { authMethod: 'link' });
    await screen.findByRole('button', { name: /Approve$/ });
    const context = { userId: store.getState().auth.user!.id, approvalId: 'ap123', revision: 1 };
    saveApprovalDraft({ ...context, comment: '<p>Typed before</p>' });
    cleanup();
    approval('ap123', { authMethod: 'link' });
    await screen.findByText('Typed before');
    clearApprovalDraft();
    setScenario({ emailCodeApprovalIds: ['ap123'] });

    const refused = vi.fn();
    window.addEventListener(STEP_UP_REQUIRED_EVENT, refused);
    fireEvent.click(screen.getByRole('button', { name: /Approve$/ }));
    cleanup();
    await waitFor(() => expect(refused).toHaveBeenCalled());
    window.removeEventListener(STEP_UP_REQUIRED_EVENT, refused);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(readApprovalDraft(context)).toBe('');
  });

  it('lets an email-code sign-in decide, and a shared link when no code is asked for', async () => {
    const first = approval('ap123', { emailCodeApprovalIds: ['ap123'] });
    expect(await screen.findByRole('button', { name: /Approve$/ })).toBeEnabled();
    first.unmount();
    approval('ap123', { authMethod: 'link', emailCodeApprovalIds: [] });
    expect(await screen.findByRole('button', { name: /Approve$/ })).toBeEnabled();
  });

  it('shows free-form details', async () => {
    approval('ap127');
    expect(await screen.findAllByText(/Soft launch to your staff first/)).not.toHaveLength(0);
  });

  it('shows the unavailable page for an approval in a project the person lost', async () => {
    approval('ap121', { userId: 'u-jamie', removedProjects: { 'u-jamie': ['p7'] } });
    expect(await screen.findByText("This item isn't available")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to approvals' })).toBeInTheDocument();
  });

  it('locks the approval discussion for a Viewer', async () => {
    approval('ap123', { userId: 'u-sam' });
    expect(await screen.findByText("Client Viewers can't comment.")).toBeInTheDocument();
  });
});

describe('Change requests list', () => {
  it('shows the stats and rows', async () => {
    renderPortal(<ChangeRequestsPage />, { path: '/change-requests', route: '/change-requests' });
    expect(await screen.findByText('Add a cookie consent banner')).toBeInTheDocument();
    expect(screen.getByText('Needs your reply')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New change request/ })).toBeInTheDocument();
  });

  it('locks "New change request" for a Viewer', async () => {
    renderPortal(<ChangeRequestsPage />, { path: '/change-requests', route: '/change-requests', scenario: { userId: 'u-sam' } });
    expect(await screen.findByText("Client Viewers can't submit change requests.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New change request/ })).not.toBeInTheDocument();
  });

  it('submits a new request and opens it', async () => {
    renderPortal(<ChangeRequestsPage />, { path: '/change-requests', route: '/change-requests' });
    await userEvent.click(await screen.findByRole('button', { name: /New change request/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByPlaceholderText('A short summary of the change'), 'Add dark mode');
    await userEvent.type(within(dialog).getByPlaceholderText('What do you need, and why?'), 'Dark theme for the whole site');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Submit request' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toMatch(/^\/change-requests\/cr/));
  });

  it('keeps typed fields and the attachment after upload confirms (projects list refetch)', async () => {
    renderPortal(<ChangeRequestsPage />, { path: '/change-requests', route: '/change-requests' });
    await userEvent.click(await screen.findByRole('button', { name: /New change request/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByPlaceholderText('A short summary of the change'), 'Keep my title');
    const file = new File(['hello'], 'brief.pdf', { type: 'application/pdf' });
    await userEvent.upload(within(dialog).getByTestId('cr-attachment-input'), file);
    expect(await within(dialog).findByText('brief.pdf')).toBeInTheDocument();
    // confirmUpload invalidates V2Projects; a buggy reset effect would clear the form here.
    await waitFor(() => {
      expect(within(dialog).getByDisplayValue('Keep my title')).toBeInTheDocument();
      expect(within(dialog).getByText('brief.pdf')).toBeInTheDocument();
    });
  });
});

describe('Change request detail', () => {
  it('shows "No estimate yet" instead of a zero', async () => {
    changeRequest('cr8');
    expect(await screen.findByText(/No estimate yet/)).toBeInTheDocument();
  });

  it('shows the estimate when there is one', async () => {
    changeRequest('cr6');
    expect(await screen.findByText('12 h · $960')).toBeInTheDocument();
  });

  it('lets the requester send the information a team asked for', async () => {
    changeRequest('cr7', { userId: 'u-jamie' });
    const box = await screen.findByPlaceholderText('Add the information they asked for…');
    await userEvent.type(box, 'Pro plan, double opt-in please');
    await userEvent.click(screen.getByRole('button', { name: 'Send information' }));
    expect(await screen.findByText('Pro plan, double opt-in please')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByPlaceholderText('Add the information they asked for…')).not.toBeInTheDocument());
  });

  it('locks the reply for a Viewer', async () => {
    changeRequest('cr7', { userId: 'u-sam' });
    expect(await screen.findByText("Client Viewers can't reply to change requests.")).toBeInTheDocument();
  });

  it('cancels after a confirmation', async () => {
    changeRequest('cr9', { userId: 'u-jamie' });
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel this request' }));
    const dialog = (await screen.findByText('Cancel request', { selector: 'span' })).closest('.ant-modal') as HTMLElement;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' }));
    expect(await screen.findByText('This request was cancelled.')).toBeInTheDocument();
  });

  it('does not offer cancel on a closed request', async () => {
    changeRequest('cr4');
    await screen.findAllByText('Update footer legal links');
    expect(screen.queryByRole('button', { name: 'Cancel this request' })).not.toBeInTheDocument();
  });

  it('shows the unavailable page for a missing request', async () => {
    changeRequest('nope');
    expect(await screen.findByText("This item isn't available")).toBeInTheDocument();
  });
});

describe('Mobile card field visibility', () => {
  const originalWidth = window.innerWidth;

  const setWidth = (width: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
    window.dispatchEvent(new Event('resize'));
  };

  it('hides optional fields on ApprovalsPage mobile cards while keeping titles visible', async () => {
    setWidth(390);
    try {
      renderPortal(<ApprovalsPage />, { path: '/approvals', route: '/approvals' });
      const title = await screen.findByText('Approve homepage wireframe v3');
      const card = title.closest('button')!;
      expect(within(card).getByText(/AP-/)).toBeInTheDocument();
      expect(within(card).getByText('Awaiting Approval')).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Fields' }));
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Status' }));
      await userEvent.click(screen.getByRole('checkbox', { name: 'ID' }));

      expect(within(card).getByText('Approve homepage wireframe v3')).toBeInTheDocument();
      expect(within(card).queryByText('Awaiting Approval')).not.toBeInTheDocument();
      expect(within(card).queryByText(/AP-/)).not.toBeInTheDocument();
    } finally {
      setWidth(originalWidth);
      localStorage.clear();
    }
  });

  it('hides optional fields on ChangeRequestsPage mobile cards while keeping titles visible', async () => {
    setWidth(390);
    try {
      renderPortal(<ChangeRequestsPage />, { path: '/change-requests', route: '/change-requests' });
      const title = await screen.findByText('Add a cookie consent banner');
      const card = title.closest('button')!;
      expect(within(card).getByText(/CR-/)).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Fields' }));
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Status' }));
      await userEvent.click(screen.getByRole('checkbox', { name: 'Priority' }));

      expect(within(card).getByText('Add a cookie consent banner')).toBeInTheDocument();
      expect(within(card).queryByText('More info')).not.toBeInTheDocument();
    } finally {
      setWidth(originalWidth);
      localStorage.clear();
    }
  });

  it('sorts ApprovalsPage mobile cards via the shared mobile sort selector and switches tab-specific options', async () => {
    setWidth(390);
    try {
      renderPortal(<ApprovalsPage />, { path: '/approvals', route: '/approvals' });
      await screen.findByText('Approve homepage wireframe v3');

      const cardTitles = () =>
        Array.from(document.querySelectorAll('button.portal-brand-hover .ant-typography strong, button.portal-brand-hover strong')).map(
          el => el.textContent
        );

      const sortSelect = screen.getByRole('combobox', { name: 'Sort by' });
      await userEvent.click(sortSelect);
      expect(await screen.findByTitle('Due (oldest first)')).toBeInTheDocument();
      await userEvent.keyboard('{Escape}');

      await userEvent.click(screen.getByRole('radio', { name: /All/ }));
      await userEvent.click(sortSelect);
      await userEvent.click(await screen.findByTitle('Approval (Z–A)'));
      const desc = cardTitles();
      expect(desc.length).toBeGreaterThan(1);
      expect(desc).toEqual([...desc].sort((a, b) => (b ?? '').localeCompare(a ?? '')));

      await userEvent.click(sortSelect);
      await userEvent.click(await screen.findByTitle('Approval (A–Z)'));
      const asc = cardTitles();
      expect(asc).toEqual([...asc].sort((a, b) => (a ?? '').localeCompare(b ?? '')));

      await userEvent.click(screen.getByRole('radio', { name: /Completed/ }));
      await userEvent.click(sortSelect);
      expect(await screen.findByTitle('Approved / rejected by (A–Z)')).toBeInTheDocument();
      expect(screen.queryByTitle('Due (oldest first)')).not.toBeInTheDocument();
      // A sort both tabs have is kept.
      expect(document.querySelector('.ant-select-selection-item')).toHaveTextContent('Approval (A–Z)');
      await userEvent.keyboard('{Escape}');
    } finally {
      setWidth(originalWidth);
      localStorage.clear();
    }
  });

  it('stops ordering by a column the next tab does not have', async () => {
    setWidth(390);
    try {
      renderPortal(<ApprovalsPage />, { path: '/approvals', route: '/approvals' });
      await screen.findByText('Approve homepage wireframe v3');
      await userEvent.click(screen.getByRole('combobox', { name: 'Sort by' }));
      await userEvent.click(await screen.findByTitle('Due (oldest first)'));
      const selected = () => document.querySelector('.ant-select-selection-item');
      expect(selected()).toHaveTextContent('Due (oldest first)');

      await userEvent.click(screen.getByRole('radio', { name: /Completed/ }));
      expect(selected()).toHaveTextContent('Default order');
      // Really cleared, not just hidden: coming back does not bring it up again.
      await userEvent.click(screen.getByRole('radio', { name: /All/ }));
      expect(selected()).toHaveTextContent('Default order');
    } finally {
      setWidth(originalWidth);
      localStorage.clear();
    }
  });

  it('sorts ChangeRequestsPage mobile cards via the shared mobile sort selector', async () => {
    setWidth(390);
    try {
      renderPortal(<ChangeRequestsPage />, { path: '/change-requests', route: '/change-requests' });
      await screen.findByText('Add a cookie consent banner');

      const cardTitles = () =>
        Array.from(document.querySelectorAll('button.portal-brand-hover strong')).map(el => el.textContent);

      const sortSelect = screen.getByRole('combobox', { name: 'Sort by' });
      await userEvent.click(sortSelect);
      await userEvent.click(await screen.findByTitle('Request (Z–A)'));
      const desc = cardTitles();
      expect(desc.length).toBeGreaterThan(1);
      expect(desc).toEqual([...desc].sort((a, b) => (b ?? '').localeCompare(a ?? '')));

      await userEvent.click(sortSelect);
      await userEvent.click(await screen.findByTitle('Request (A–Z)'));
      const asc = cardTitles();
      expect(asc).toEqual([...asc].sort((a, b) => (a ?? '').localeCompare(b ?? '')));
    } finally {
      setWidth(originalWidth);
      localStorage.clear();
    }
  });

  it('scrolls editor and nudge into view and focuses the comment editor on first phone tap', async () => {
    setWidth(360);
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const scrollIntoViewSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewSpy;

    try {
      approval('ap123');
      await userEvent.click(await screen.findByRole('button', { name: 'Request changes' }));
      expect(await screen.findByText(/Tell your team what to change/)).toBeInTheDocument();

      await waitFor(() => {
        expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' });
        expect(screen.getByRole('textbox', { name: 'Decision comment' })).toHaveFocus();
      });
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
      setWidth(originalWidth);
      localStorage.clear();
    }
  });

  it('scrolls a scrollable modal body so editor and nudge clear the sticky footer on phone', async () => {
    setWidth(360);
    const scrollBySpy = vi.fn();

    try {
      approval('ap123');
      const requestBtn = await screen.findByRole('button', { name: 'Request changes' });
      const modalBody = document.querySelector('.ant-modal-body') as HTMLElement;
      const textbox = screen.getByRole('textbox', { name: 'Decision comment' });
      const fieldWrapper = textbox.parentElement as HTMLElement;
      const stickyFooter = requestBtn.closest('div[style*="position: sticky"]') as HTMLElement;

      Object.defineProperty(modalBody, 'scrollHeight', { configurable: true, value: 1200 });
      Object.defineProperty(modalBody, 'clientHeight', { configurable: true, value: 668 });
      modalBody.style.overflowY = 'auto';
      modalBody.scrollBy = scrollBySpy;
      modalBody.getBoundingClientRect = () => ({ top: 72, bottom: 740, left: 0, right: 360, width: 360, height: 668, x: 0, y: 72, toJSON: () => {} });
      stickyFooter.getBoundingClientRect = () => ({ top: 630, bottom: 740, left: 0, right: 360, width: 360, height: 110, x: 0, y: 630, toJSON: () => {} });
      fieldWrapper.getBoundingClientRect = () => ({ top: 540, bottom: 720, left: 24, right: 336, width: 312, height: 180, x: 24, y: 540, toJSON: () => {} });

      await userEvent.click(requestBtn);
      await waitFor(() => {
        expect(scrollBySpy).toHaveBeenCalledWith({ top: 102, behavior: 'smooth' });
      });
    } finally {
      setWidth(originalWidth);
      localStorage.clear();
    }
  });

  it('guards against quick double tap on phone Request changes, wraps footer, and allows a later deliberate tap', async () => {
    setWidth(360);
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();

    try {
      approval('ap123');
      const requestBtn = await screen.findByRole('button', { name: 'Request changes' });

      // Quick double tap must nudge once and NOT submit without a comment.
      await userEvent.dblClick(requestBtn);
      expect(await screen.findByText(/Tell your team what to change/)).toBeInTheDocument();
      expect(screen.queryByText(/Changes requested by/)).not.toBeInTheDocument();

      const confirmBtn = screen.getByRole('button', { name: 'Request changes without a comment' });
      expect(confirmBtn).toBeDisabled();
      expect(confirmBtn).toHaveStyle({ whiteSpace: 'normal', maxWidth: '100%' });

      // Once cooldown passes, a later deliberate tap submits.
      await waitFor(() => expect(confirmBtn).toBeEnabled(), { timeout: 1500 });
      await userEvent.click(confirmBtn);
      expect(await screen.findByText(/Changes requested by Alex Chen/)).toBeInTheDocument();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
      setWidth(originalWidth);
      localStorage.clear();
    }
  });

  it('respects prefers-reduced-motion when scrolling the comment editor into view on phone', async () => {
    setWidth(360);
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const originalMatchMedia = window.matchMedia;
    const scrollIntoViewSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewSpy;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;

    try {
      approval('ap123');
      await userEvent.click(await screen.findByRole('button', { name: 'Request changes' }));
      await waitFor(() => {
        expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'auto', block: 'nearest' });
      });
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
      window.matchMedia = originalMatchMedia;
      setWidth(originalWidth);
      localStorage.clear();
    }
  });
});
