import { useRef, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderPortal } from '@/test/renderPortal';
import { setScenario } from '@/test/fakeApi/scenario';
import { clearApprovalDraft, readApprovalDraft, saveApprovalDraft } from '@/utils/approvalDraft';
import { STEP_UP_REQUIRED_EVENT } from '@/utils/stepUp';
import ApprovalsPage from '../ApprovalsPage';

// A dialog that fades out keeps its last content for a moment. Tests have no animations, so this one keeps it.
vi.mock('@/components/v2/DetailModal', () => ({
  DetailModal: ({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) => {
    const last = useRef(children);
    if (open) last.current = children;
    return (
      <div>
        <button onClick={onClose}>Close dialog</button>
        {last.current}
      </div>
    );
  },
}));

it('does not keep a comment when the refusal arrives while the approval is closing', async () => {
  const open = () => renderPortal(<ApprovalsPage />, { path: '/approvals/:id?', route: '/approvals/ap123', scenario: { authMethod: 'link' } });
  const { store } = open();
  await screen.findByRole('button', { name: /Approve$/ });
  const context = { userId: store.getState().auth.user!.id, approvalId: 'ap123', revision: 1 };
  saveApprovalDraft({ ...context, comment: '<p>Typed before</p>' });
  cleanup();
  open();
  await screen.findByText('Typed before');
  clearApprovalDraft();
  setScenario({ emailCodeApprovalIds: ['ap123'] });

  const refused = vi.fn();
  window.addEventListener(STEP_UP_REQUIRED_EVENT, refused);
  fireEvent.click(screen.getByRole('button', { name: /Approve$/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
  expect(screen.getByText('Typed before')).toBeInTheDocument();
  await waitFor(() => expect(refused).toHaveBeenCalled());
  window.removeEventListener(STEP_UP_REQUIRED_EVENT, refused);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(readApprovalDraft(context)).toBe('');
});
