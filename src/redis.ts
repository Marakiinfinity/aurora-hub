// Pub/sub between the state changes and the websocket clients: widget
// models are published on `widget:<id>` and every hub process fans them out
// to its own clients. Redis in production; an in-process bus in tests.

import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';

export type BusHandler = (channel: string, message: string) => void;

export interface Bus {
  ping(): Promise<unknown>;
  publish(channel: string, message: string): Promise<unknown>;
  /** Receives every `widget:*` message, this process's own included. */
  subscribe(handler: BusHandler): Promise<void>;
  close(): Promise<void>;
}

export function openRedis(url: string): Bus {
  const r = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 2 });
  let sub: Redis | null = null;
  return {
    ping: () => r.ping(),
    publish: (c, m) => r.publish(c, m),
    async subscribe(handler) {
      // A subscribed connection can't run other commands: a second one.
      sub ??= r.duplicate();
      sub.on('pmessage', (_pattern, channel, message) => handler(channel, message));
      await sub.psubscribe('widget:*');
    },
    close: async () => {
      sub?.disconnect();
      r.disconnect();
    },
  };
}

export function localBus(): Bus {
  const e = new EventEmitter();
  return {
    ping: async () => 'PONG',
    publish: async (c, m) => {
      queueMicrotask(() => e.emit('message', c, m));
      return 1;
    },
    subscribe: async (handler) => {
      e.on('message', (c: string, m: string) => {
        if (c.startsWith('widget:')) handler(c, m);
      });
    },
    close: async () => {
      e.removeAllListeners();
    },
  };
}
