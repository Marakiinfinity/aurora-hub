// A card by its title: its heading, or, alone on its page (web/src/widgets.tsx CardAlone), its
// region's name, since the bar names the page and the card draws no heading of its own.

import type { Page } from '@playwright/test';

export const cardOf = (page: Page, title: string | RegExp) => {
  const re = typeof title === 'string' ? new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) : title;
  return page
    .locator('section.card', { has: page.locator('.card-head h2', { hasText: re }) })
    .or(page.locator('section.card').and(page.getByRole('region', { name: re })));
};
