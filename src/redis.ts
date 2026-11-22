import { Redis } from 'ioredis';

export interface Bus {
  ping(): Promise<unknown>;
  publish(channel: string, message: string): Promise<unknown>;
  close(): Promise<void>;
}

export function openRedis(url: string): Bus {
  const r = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 2 });
  return {
    ping: () => r.ping(),
    publish: (c, m) => r.publish(c, m),
    close: async () => {
      r.disconnect();
    },
  };
}
