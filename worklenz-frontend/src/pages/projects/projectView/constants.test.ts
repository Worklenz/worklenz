import { describe, expect, it } from 'vitest';

import { PROJECT_SETTINGS_MENU_KEY } from './constants';

describe('projectView constants', () => {
  it('exposes expected menu constant', () => {
    expect(PROJECT_SETTINGS_MENU_KEY).toBe('__project_settings__');
  });
});
