import { render, screen } from '@testing-library/react';
import { SOFT_COLOR_CLASS, softColorVars } from '@/utils/soft-color';
import { describe, expect, it } from 'vitest';
import CustomNumberLabel from './CustomNumberLabel';

describe('CustomNumberLabel', () => {
  it.each(['#75C997', '#154C9B'])('tints a %s aggregated-label for both themes', color => {
    render(
      <CustomNumberLabel labelList={['Launch', 'Design']} namesString="2 labels" color={color} />
    );

    const chip = screen.getByText('2 labels');
    expect(chip).toHaveClass(SOFT_COLOR_CLASS);
    expect(chip).toHaveStyle(softColorVars(color) as Record<string, string>);
  });
});
