import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import UtilizationThresholds from './utilization-thresholds';

const update = vi.hoisted(() => vi.fn().mockResolvedValue({ done: true }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/api/admin-center/admin-center.api.service', () => ({
  adminCenterApiService: { updateUtilizationThresholds: update },
}));

const organization = {
  utilization_optimal_min_threshold_percent: '80',
  utilization_optimal_max_threshold_percent: '100',
} as never;

describe('utilization thresholds', () => {
  it('saves a changed band and refuses a maximum below the minimum', async () => {
    const user = userEvent.setup();
    const refetch = vi.fn();
    render(<UtilizationThresholds organization={organization} refetch={refetch} />);
    const maximum = screen.getByLabelText('Optimal up to (%)');
    expect(maximum).toHaveValue('100');

    await user.clear(maximum);
    await user.type(maximum, '70');
    await user.click(screen.getByRole('button', { name: 'saveButton' }));
    expect(await screen.findByText('The maximum must be higher than the minimum')).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();

    await user.clear(maximum);
    await user.type(maximum, '120');
    await user.click(screen.getByRole('button', { name: 'saveButton' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(80, 120));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
  });
});
