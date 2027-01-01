import { render, screen } from '@testing-library/react';
import { SOFT_COLOR_CLASS, softColorVars } from '@/utils/soft-color';
import { describe, expect, it } from 'vitest';
import CustomColordLabel from './CustomColordLabel';

describe('CustomColordLabel', () => {
  it.each(['#70A6F3', '#154C9B'])('tints a %s label for both themes', color => {
    render(<CustomColordLabel label={{ name: 'Launch', color }} />);

    const labelText = screen.getByText('Launch');
    const chip = labelText.parentElement;
    expect(chip).toHaveClass(SOFT_COLOR_CLASS);
    expect(chip).toHaveStyle(softColorVars(color) as Record<string, string>);
  });
});
