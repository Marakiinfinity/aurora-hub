// A planner's View as (/plan/as/<login>): that person's home, as their roles
// lead them to it and their access scopes it, read only, under a bar saying
// whose it is. Their data comes through /api/plan/as/<login>/... (the hooks
// read web/src/viewAs.tsx); writes are left out, so nothing is done as them.

import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { ControlRoomPage, ViewAsAnother } from './ControlRoom';
import { HOMES, homeOf, NAV, navRoles } from './nav';
import { ContributePage, QaPage } from './Pages';
import { PulsePage } from './Pulse';
import { RoleViewContext } from './roleView';
import { follow, signIn } from './route';
import { TodayPage } from './Today';
import { setPageTitle } from './title';
import { ViewAsProvider, type Viewed } from './viewAs';
import { Pending } from './widgets';

/** Their whole home, whichever of your roles you picked under the logo. */
const WHOLE = { view: 'all', hats: [] } as const;

export function ViewAsPage({ login }: { login: string }) {
  const path = `/api/plan/as/${encodeURIComponent(login)}`;
  const { data, error } = useQuery<Viewed>({
    queryKey: ['page', path],
    staleTime: 10_000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(path, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as Viewed;
    },
  });
  // The tab says whose home it is; the home's own title comes first, so this is set after it.
  const who = data?.login ?? login;
  const drawn = !!data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: set again once the home is drawn, after its own.
  useEffect(() => {
    setPageTitle(`View as ${who}`);
    return () => setPageTitle(null);
  }, [who, drawn]);
  if (!data)
    return (
      <main className="page">
        {error?.message === '403' ? (
          <p className="empty">View as is for the planners.</p>
        ) : error?.message === '404' ? (
          // A dead end otherwise: the way back, and someone else to view as.
          <div className="view-as-out">
            <p className="empty">{login} doesn't sign in to the Hub.</p>
            <ViewAsAnother />
            <a href={HOMES.planner} onClick={follow(HOMES.planner)}>
              Back to the Control room
            </a>
          </div>
        ) : error?.message === '503' ? (
          <p className="empty">Who signs in can't be read from GitHub now: try again in a minute.</p>
        ) : (
          <Pending error={error} />
        )}
      </main>
    );
  const roles = navRoles(data.roles, data.access);
  const home = homeOf(roles, data.access);
  const label = NAV.find((p) => p.path === home)?.label ?? home;
  return (
    <ViewAsProvider viewed={data}>
      <RoleViewContext.Provider value={WHOLE}>
        <div className="view-as-bar" role="status">
          <span>
            Viewing as <b>{data.login}</b>: their {label}, as their access shows it. Read only.
          </span>
          <a href={HOMES.planner} onClick={follow(HOMES.planner)}>
            Back to the Control room
          </a>
        </div>
        {home === '/plan' ? (
          <ControlRoomPage />
        ) : home === '/qa' ? (
          <QaPage />
        ) : home === '/contribute' ? (
          <ContributePage />
        ) : home === '/today' ? (
          <TodayPage />
        ) : (
          <PulsePage roles={roles} home={{ path: home, label }} />
        )}
      </RoleViewContext.Provider>
    </ViewAsProvider>
  );
}
