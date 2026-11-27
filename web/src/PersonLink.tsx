// A person's name, to their page (/person/<login>): wherever the Hub names
// someone, one click shows all they are on.

import { follow, personPath } from './route';

export function PersonLink({ login }: { login: string }) {
  return (
    <a className="person-link" href={personPath(login)} onClick={follow(personPath(login))}>
      {login}
    </a>
  );
}
