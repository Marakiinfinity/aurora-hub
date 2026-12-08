// A person's name, to their page (/person/<login>): wherever the Hub names
// someone, one click shows all they are on. Their nickname when they have
// one (web/src/names.tsx), their login on hover.

import { useProfiles } from './names';
import { follow, personPath } from './route';

export function PersonLink({ login }: { login: string }) {
  const { nameOf } = useProfiles();
  return (
    <a className="person-link" href={personPath(login)} onClick={follow(personPath(login))} title={`@${login}`}>
      {nameOf(login)}
    </a>
  );
}
