import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MenuProps } from '@/shared/antd-imports';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

import { MoreTabsTrigger } from './MoreTabsTrigger';

describe('MoreTabsTrigger', () => {
  it('renders nothing when menu is null', () => {
    const { container } = render(<MoreTabsTrigger menu={null} isSoftwareProject={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders software "More" button with down icon and opens menu on click', async () => {
    const onClick = vi.fn();
    const menu: MenuProps = {
      items: [{ key: 'roadmap', label: 'Roadmap' }],
      onClick,
    };

    render(<MoreTabsTrigger menu={menu} isSoftwareProject />);

    const trigger = screen.getByRole('button', { name: /More/i });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger.querySelector('[aria-label="down"]')).toBeInTheDocument();

    fireEvent.click(trigger);
    const menuItem = await screen.findByText('Roadmap');
    fireEvent.click(menuItem);
    expect(onClick).toHaveBeenCalled();
  });

  it('renders regular "+" button inside inline-spaced wrapper and opens menu on click', async () => {
    const onClick = vi.fn();
    const menu: MenuProps = {
      items: [{ key: 'workload', label: 'Workload' }],
      onClick,
    };

    render(<MoreTabsTrigger menu={menu} isSoftwareProject={false} />);

    const trigger = screen.getByRole('button', { name: 'More' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger.querySelector('[aria-label="plus"]')).toBeInTheDocument();
    expect(trigger.parentElement).toHaveStyle({ marginInlineStart: '16px' });

    fireEvent.click(trigger);
    const menuItem = await screen.findByText('Workload');
    fireEvent.click(menuItem);
    expect(onClick).toHaveBeenCalled();
  });
});
