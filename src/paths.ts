// The folders the server reads at run time, from one root. This file sits
// one level under the root in every layout: src/paths.ts when tsx or the
// tests run the sources, and the bundle's dist/index.js or
// dist/backfill-cli.js (scripts/bundle.mjs) in the image, where the root is
// /app. Keeping them here means a path never depends on which module asks.

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Drizzle's SQL migrations (drizzle/). */
export const migrationsFolder = join(appRoot, 'drizzle');

/** The GraphQL documents, also sent as they are by scripts/record-github.sh. */
export const queriesFolder = join(appRoot, 'src', 'github', 'queries');

/** The built web app (Vite output, `npm run build:web`); without one, `/` shows a bare page. */
export const webRoot = join(appRoot, 'dist', 'web');
