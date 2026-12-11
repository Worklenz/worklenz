import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import RefreshButton from './RefreshButton';

describe('RefreshButton', () => {
  it('is a labelled circle button that refreshes on click', () => {
    const onClick = vi.fn();
    render(<RefreshButton label="Refresh members" onClick={onClick} />);

    const button = screen.getByRole('button', { name: 'Refresh members' });
    fireEvent.click(button);

    expect(onClick).toHaveBeenCalled();
    expect(button.className).toContain('ant-btn-circle');
  });

  it('spins the icon only while refreshing', () => {
    const { container, rerender } = render(<RefreshButton label="Refresh" />);
    expect(container.querySelector('.anticon-spin')).toBeNull();

    rerender(<RefreshButton label="Refresh" isRefreshing />);
    expect(container.querySelector('.anticon-spin')).not.toBeNull();
  });
});
