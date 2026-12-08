// How the Hub names people (docs/access.md, "Nicknames and custom roles"):
// someone's nickname in place of their login wherever a page shows a person
// (Avatar, PersonLink, the Team page…), their login kept on hover and as
// "@login" where it helps; and their custom role, with its icon, next to
// their roles. One read for every page (`GET /api/profiles`), refreshed with
// the page's focus and after a change.

import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import type { CustomRole, PersonProfile } from '../../src/domain/people';
import type { ProfilesAnswer } from './types';

/** The query everyone shares: invalidated after a nickname or a custom role changes. */
export const PROFILES_KEY = ['profiles'];

/** After a nickname or a custom role changes: everyone's names, and the Team page's history that tells it. */
export function refreshNames(qc: import('@tanstack/react-query').QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: PROFILES_KEY }),
    qc.invalidateQueries({ queryKey: ['priorities'] }),
  ]);
}

async function readProfiles(): Promise<ProfilesAnswer> {
  const r = await fetch('/api/profiles');
  // Signed out, or the Hub away: logins as they are, and no sign-in asked for.
  if (!r.ok) return { people: [] };
  return (await r.json()) as ProfilesAnswer;
}

/** Someone's Hub name: their nickname, or their login. */
export function nameOf(login: string, profiles: ReadonlyMap<string, PersonProfile>): string {
  return profiles.get(login.toLowerCase())?.nickname ?? login;
}

/** Everyone's profile by lower-case login, and their names. */
export function useProfiles() {
  const { data } = useQuery({ queryKey: PROFILES_KEY, queryFn: readProfiles, staleTime: 60_000 });
  return useMemo(() => {
    const by = new Map((data?.people ?? []).map((p) => [p.login, p]));
    return {
      profileOf: (login: string) => by.get(login.toLowerCase()),
      nameOf: (login: string) => nameOf(login, by),
    };
  }, [data]);
}

type Icons = Record<string, import('@tabler/icons-react').Icon>;
let loading: Promise<Icons> | null = null;

/** The custom roles' icons, loaded the first time one is needed; null until then. */
export function useBadgeIcons(): Icons | null {
  const [icons, setIcons] = useState<Icons | null>(null);
  useEffect(() => {
    let live = true;
    loading ??= import('./badgeIcons').then((m) => m.BADGE_ICON_COMPONENTS);
    void loading.then((i) => {
      if (live) setIcons(i);
    });
    return () => {
      live = false;
    };
  }, []);
  return icons;
}

/** A custom role as a tag, its icon before its words. */
export function CustomRoleTag({ role }: { role: CustomRole }) {
  const icons = useBadgeIcons();
  const Icon = icons?.[role.icon];
  return (
    <span className="tag custom-role" title="Custom role">
      {Icon ? <Icon size={13} aria-hidden /> : <span className="custom-role-blank" aria-hidden />}
      {role.text}
    </span>
  );
}
