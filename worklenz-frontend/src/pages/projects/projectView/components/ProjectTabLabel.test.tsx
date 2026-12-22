import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

import { ProjectTabLabel } from './ProjectTabLabel';

describe('ProjectTabLabel', () => {
  it('renders the label text without pin button or crown when disabled and showPin are false', () => {
    render(<ProjectTabLabel label="Files" showPin={false} isPinned={false} onPin={vi.fn()} />);

    expect(screen.getByText('Files')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'crown' })).not.toBeInTheDocument();
  });

  it('renders crown icon and disabled tooltip reason when disabled, hiding pin button', async () => {
    render(
      <ProjectTabLabel
        label="Roadmap"
        disabled
        disabledReason="Upgrade plan"
        showPin
        isPinned={false}
        onPin={vi.fn()}
      />
    );

    expect(screen.getByRole('img', { name: 'crown' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    fireEvent.mouseOver(screen.getByText('Roadmap'));
    expect(await screen.findByText('Upgrade plan')).toBeInTheDocument();
  });

  it('renders unpinned pin button, calls onPin, and stops click propagation', () => {
    const onPin = vi.fn();
    const onParentClick = vi.fn();

    render(
      <div onClick={onParentClick}>
        <ProjectTabLabel label="Task List" showPin isPinned={false} onPin={onPin} />
      </div>
    );

    const button = screen.getByRole('button', { name: 'pushpin' });
    expect(button).toHaveAttribute('title', 'pinTab');
    expect(button.querySelector('[aria-label="pushpin"]')).toBeInTheDocument();

    fireEvent.click(button);
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onParentClick).not.toHaveBeenCalled();
  });

  it('renders pinned state with unpinTab title and rotated filled icon', () => {
    render(<ProjectTabLabel label="Board" showPin isPinned onPin={vi.fn()} />);

    const button = screen.getByRole('button', { name: 'pushpin' });
    expect(button).toHaveAttribute('title', 'unpinTab');
    const icon = button.querySelector('[aria-label="pushpin"]');
    expect(icon).toHaveStyle({ transform: 'rotate(-45deg)' });
  });
});
