import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

import { HeaderPinCheckbox } from './HeaderPinCheckbox';

describe('HeaderPinCheckbox', () => {
  it('renders unchecked checkbox with show-in-header tooltip and calls onChange(true)', async () => {
    const onChange = vi.fn();
    const onParentClick = vi.fn();

    render(
      <div onClick={onParentClick}>
        <HeaderPinCheckbox isPinned={false} onChange={onChange} />
      </div>
    );

    const checkbox = screen.getByRole('checkbox');
    expect(checkbox).not.toBeChecked();

    fireEvent.mouseOver(checkbox);
    expect(await screen.findByText('Show in header')).toBeInTheDocument();

    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(onParentClick).not.toHaveBeenCalled();
  });

  it('renders checked checkbox with remove-from-header tooltip and calls onChange(false)', async () => {
    const onChange = vi.fn();

    render(<HeaderPinCheckbox isPinned onChange={onChange} />);

    const checkbox = screen.getByRole('checkbox');
    expect(checkbox).toBeChecked();

    fireEvent.mouseOver(checkbox);
    expect(await screen.findByText('Remove from header')).toBeInTheDocument();

    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith(false);
  });
});
