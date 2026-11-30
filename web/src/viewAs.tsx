// A planner's View as (/plan/as/<login>): someone's home drawn with their
// data, as their access scopes it, read only. Inside it, the data hooks
// (useWidget, the pages' reads, the Control room's) ask for that person's
// under /api/plan/as/<login>/..., and the controls that write are left out:
// a write would be the planner's own, never that person's (src/http/viewer.ts).

import { createContext, type ReactNode, useContext } from 'react';
import type { Access } from './types';

export interface Viewed {
  login: string;
  roles: string[];
  access: Access;
}

const ViewAsContext = createContext<Viewed | null>(null);

export function ViewAsProvider({ viewed, children }: { viewed: Viewed; children: ReactNode }) {
  return <ViewAsContext.Provider value={viewed}>{children}</ViewAsContext.Provider>;
}

/** The person viewed as, or null on one's own pages. */
export const useViewAs = () => useContext(ViewAsContext);

/** Where a read goes: `/api/<what>` as is, or that person's under View as. */
export function viewedPath(viewed: Viewed | null, path: string): string {
  if (!viewed || !path.startsWith('/api/')) return path;
  return `/api/plan/as/${encodeURIComponent(viewed.login)}/${path.slice('/api/'.length)}`;
}
