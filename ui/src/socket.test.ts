import { describe, expect, it } from 'vitest';
import { openSocket, relayUrl } from './socket';

describe('relayUrl', () => {
  it('carries the server and the token to the relay, never to the upstream', () => {
    const url = relayUrl('http://localhost:4000', 'tok en/+', 'tazzina');
    expect(url.startsWith('ws://')).toBe(true);
    expect(url).toContain('/dev/socket?');
    expect(url).toContain('token=tok+en%2F%2B');
    expect(url).toContain('user=tazzina');
    expect(url).toContain('server=http%3A%2F%2Flocalhost%3A4000');
  });
});

describe('openSocket in a browser', () => {
  it('answers "not yet" instead of dropping a verb on a socket that is opening', () => {
    // Outside Tauri there is no IPC, so this is the WebSocket path. Node has a
    // global WebSocket, so the connection really starts and really closes.
    const opened = openSocket(
      { server: 'http://localhost:4000', token: 't', user: 'tazzina' },
      { onLine: () => {} },
    );
    expect(typeof opened.send).toBe('function');
    expect(opened.send('{"type":"verb"}')).toBe(false);
    opened.close();
  });
});
