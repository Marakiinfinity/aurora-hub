import { describe, expect, it } from 'vitest';
import { parseTrustProxy } from '../../src/config/config.js';

describe('TRUST_PROXY', () => {
  it('is the private ranges when not set', () => {
    expect(parseTrustProxy(undefined)).toEqual(['loopback', 'uniquelocal']);
    expect(parseTrustProxy('  ')).toEqual(['loopback', 'uniquelocal']);
  });

  it("takes the proxies' addresses, ranges and named ranges, comma-separated", () => {
    expect(parseTrustProxy('10.0.0.5')).toEqual(['10.0.0.5']);
    expect(parseTrustProxy('10.0.0.5, 10.0.1.0/24,fd00::1/64,loopback')).toEqual([
      '10.0.0.5',
      '10.0.1.0/24',
      'fd00::1/64',
      'loopback',
    ]);
  });

  it('refuses anything else rather than start believing the client: `true`, and a hop count Fastify ignores', () => {
    for (const bad of ['true', 'false', '1', 'npm.example', '10.0.0.5/33', '10.0.0.0/8/1', '10.0.0.5,', 'private']) {
      expect(() => parseTrustProxy(bad), bad).toThrow(/TRUST_PROXY/);
    }
  });
});
