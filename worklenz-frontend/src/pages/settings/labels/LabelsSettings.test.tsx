import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LabelsSettings from './LabelsSettings';

const mocks = vi.hoisted(() => ({ getLabels: vi.fn(), deleteById: vi.fn(), track: vi.fn() }));

vi.mock('@/shared/antd-imports', async () => ({
  ...(await import('antd')),
  ...(await import('@ant-design/icons')),
}));
vi.mock('@/api/taskAttributes/labels/labels.api.service', () => ({
  labelsApiService: { getLabels: mocks.getLabels, deleteById: mocks.deleteById },
}));
vi.mock('@/hooks/useMixpanelTracking', () => ({ useMixpanelTracking: () => ({ trackMixpanelEvent: mocks.track }) }));
vi.mock('@/hooks/useDoumentTItle', () => ({ useDocumentTitle: vi.fn() }));
vi.mock('@/app/store', () => ({ useAppSelector: () => 'light' }));
vi.mock('@/components/PinRouteToNavbarButton', () => ({ default: () => null }));
vi.mock('@components/task-list-common/labelsSelector/custom-color-label', () => ({
  default: ({ label }: { label: { name: string } }) => <span>{label.name}</span>,
}));
vi.mock('./labels-drawer', () => ({
  default: ({ drawerOpen, drawerClosed }: { drawerOpen: boolean; drawerClosed: () => void }) =>
    drawerOpen ? <button onClick={drawerClosed}>Close drawer</button> : null,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: string | { defaultValue?: string }) =>
      typeof options === 'string' ? options : options?.defaultValue ?? key,
    i18n: { resolvedLanguage: 'en' },
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('label pagination', () => {
  it('stays on the displayed page after the last page disappears and returns', async () => {
    const labels = Array.from({ length: 21 }, (_, index) => ({
      id: String(index), name: `Label ${index + 1}`, usage: 0,
    }));
    mocks.getLabels
      .mockResolvedValueOnce({ done: true, body: labels })
      .mockResolvedValueOnce({ done: true, body: labels.slice(0, 20) })
      .mockResolvedValueOnce({ done: true, body: labels });

    render(<LabelsSettings />);
    await screen.findByText('Label 1');
    fireEvent.click(screen.getByRole('button', { name: '3' }));
    expect(screen.getByText('Label 21')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create Label' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close drawer' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '2' })).toHaveAttribute('aria-current', 'page'));

    fireEvent.click(screen.getByRole('button', { name: 'Create Label' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close drawer' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '3' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '2' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Label 11')).toBeInTheDocument();
  });
});

describe('label deletion', () => {
  it('asks again and force deletes when the server reports usage the list does not show', async () => {
    const { Modal } = await import('antd');
    const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(() => ({ destroy: vi.fn(), update: vi.fn() }) as any);
    const lastConfirm = () => confirm.mock.calls[confirm.mock.calls.length - 1][0];

    mocks.getLabels.mockResolvedValue({ done: true, body: [{ id: 'l1', name: 'Release', usage: 0 }] });
    const usageMessage = 'This label is currently used by 1 template. Deleting it will remove the label from all of them.';
    mocks.deleteById
      .mockResolvedValueOnce({ done: false, body: { inUse: true, labelName: 'Release', usageCount: 0, ptUsageCount: 0, templateUsageCount: 1, totalUsage: 1 }, message: usageMessage })
      .mockResolvedValueOnce({ done: true, message: 'Label deleted successfully. Removed from 1 template.' });

    render(<LabelsSettings />);
    await screen.findByText('Release');
    fireEvent.click(screen.getByRole('button', { name: 'delete' }));

    // First confirmation: the list shows no task usage, so it deletes without force.
    expect(confirm).toHaveBeenCalledTimes(1);
    await lastConfirm().onOk?.();
    expect(mocks.deleteById).toHaveBeenNthCalledWith(1, 'l1', false);

    // The server reports template usage: ask again with its message, then force delete.
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    const { container } = render(<>{lastConfirm().content}</>);
    expect(container).toHaveTextContent('The label "Release" is still in use:');
    expect(container).toHaveTextContent('Project templates: 1');
    expect(container).not.toHaveTextContent('Tasks:');
    expect(container).not.toHaveTextContent(usageMessage);
    await lastConfirm().onOk?.();
    expect(mocks.deleteById).toHaveBeenNthCalledWith(2, 'l1', true);

    confirm.mockRestore();
  });
});
