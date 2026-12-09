import type { AddonSlotItem, AddonSlots } from './addon-types';
import { addonSlots } from 'virtual:addons-registry';

/**
 * Returns all registered addon slot items for a given extension point,
 * sorted by their `order` property (ascending).
 */
export function getAddonSlotItems<K extends keyof AddonSlots>(
  slotName: K
): AddonSlotItem[] {
  const items = (addonSlots as AddonSlots)[slotName] || [];
  return [...items].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
}

/**
 * Evaluates the `useIsVisible` hook of every add-on navigation item. The registry is
 * static, so the hooks run in the same order on every render.
 * Returns a map of item key -> visible, only for items that declare the hook.
 */
export function useAddonNavVisibility(): Record<string, boolean> {
  // No prototype, so a key such as `constructor` can never resolve to an inherited value.
  const visibility: Record<string, boolean> = Object.create(null);
  for (const item of getAddonSlotItems('navigationItems')) {
    if (item.useIsVisible) {
      // eslint-disable-next-line react-hooks/rules-of-hooks
      visibility[item.key] = item.useIsVisible();
    }
  }
  return visibility;
}
