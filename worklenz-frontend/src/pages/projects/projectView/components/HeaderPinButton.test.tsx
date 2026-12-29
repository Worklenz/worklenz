import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

import { HeaderPinButton } from './HeaderPinButton';

describe('HeaderPinButton', () => {
  it('renders an outlined pin with show-in-header tooltip and calls onChange(true)', async () => {
    const onChange = vi.fn();
    const onParentClick = vi.fn();

    render(
      <div onClick={onParentClick}>
        <HeaderPinButton isPinned={false} onChange={onChange} />
      </div>
    );

    const button = screen.getByRole('button', { name: 'Show in header' });
    expect(button).toHaveAttribute('title', 'Show in header');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(button.querySelector('[aria-label="pushpin"]')).toBeInTheDocument();

    fireEvent.mouseOver(button);
    expect(await screen.findByText('Show in header')).toBeInTheDocument();

    fireEvent.click(button);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(onParentClick).not.toHaveBeenCalled();
  });

  it('renders a filled pin with remove-from-header tooltip and calls onChange(false)', async () => {
    const onChange = vi.fn();

    render(<HeaderPinButton isPinned onChange={onChange} />);

    const button = screen.getByRole('button', { name: 'Remove from header' });
    expect(button).toHaveAttribute('title', 'Remove from header');
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button.querySelector('[aria-label="pushpin"]')).toHaveStyle({
      transform: 'rotate(-45deg)',
    });

    fireEvent.mouseOver(button);
    expect(await screen.findByText('Remove from header')).toBeInTheDocument();

    fireEvent.click(button);
    expect(onChange).toHaveBeenCalledWith(false);
  });
});
