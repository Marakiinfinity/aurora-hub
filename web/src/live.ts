// The websocket: subscribes to every widget and writes each model it
// receives into TanStack Query's cache, where the widgets read it.

import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { signIn } from './route';
import type { WidgetId } from './types';

export type LiveState = 'connecting' | 'live' | 'offline';

export function useLive(widgets: WidgetId[]): LiveState {
  const client = useQueryClient();
  const [state, setState] = useState<LiveState>('connecting');
  const key = widgets.join(',');

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const connect = () => {
      const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`;
      socket = new WebSocket(url);
      socket.onopen = () => {
        retry = 0;
        setState('live');
        socket?.send(JSON.stringify({ type: 'subscribe', widgets: key.split(',') }));
      };
      socket.onmessage = (e) => receive(client, e.data);
      socket.onclose = () => {
        setState('offline');
        if (stopped) return;
        // Back off up to 30 s; the session may have ended (the server then
        // closes with 4401), so check it too. Offline, the check fails as
        // well, and the next reconnect tries again.
        timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry++));
        fetch('/api/me').then(
          (r) => {
            if (r.status === 401 || r.status === 403) signIn();
          },
          () => {},
        );
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      socket?.close();
    };
  }, [client, key]);

  return state;
}

let pagesTimer: ReturnType<typeof setTimeout> | undefined;

function receive(client: QueryClient, raw: unknown) {
  try {
    const msg = JSON.parse(String(raw)) as { type?: string; id?: string; data?: unknown };
    // What they see changed: the views and cards it hides, and the pages, follow.
    if (msg.type === 'access') {
      // Everything read over HTTP (/api/me, the pages, a PR's panel, the
      // board, search…); the widgets come again over the socket.
      void client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'widget' });
      return;
    }
    if (msg.type === 'widget' && msg.id) {
      client.setQueryData(['widget', msg.id], msg.data);
      // The person, epic and milestone pages read the same snapshot: a change
      // to the PRs, the board or the reporters is one to them too. One
      // recompute pushes several of these: the pages are asked again once.
      if (['pulls', 'epics', 'milestones', 'work'].includes(msg.id)) {
        clearTimeout(pagesTimer);
        pagesTimer = setTimeout(() => void client.invalidateQueries({ queryKey: ['page'] }), 1000);
      }
    }
  } catch {
    // not ours
  }
}
