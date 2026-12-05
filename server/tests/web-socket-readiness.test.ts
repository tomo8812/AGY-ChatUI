import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SyncSocketClient, type SyncSocketCallbacks } from '../../web/src/api/ws';
import type { SyncEventEnvelope, WsIncomingMessage } from '../../web/src/types';

class TestSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: TestSocket[] = [];
  readyState = TestSocket.CONNECTING;
  onopen?: () => void;
  onmessage?: (message: { data: string }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  closeRequest?: { code: number; reason: string };
  send = vi.fn();

  constructor(readonly url: string) { TestSocket.instances.push(this); }
  opened() {
    this.readyState = TestSocket.OPEN;
    this.onopen?.();
  }
  receive(message: WsIncomingMessage) { this.onmessage?.({ data: JSON.stringify(message) }); }
  close(code = 1000, reason = '') {
    this.readyState = TestSocket.CLOSING;
    this.closeRequest = { code, reason };
  }
  closed(code = 1006, reason = '') {
    this.readyState = TestSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

const evt = (userSeq: number): SyncEventEnvelope => ({
  seq: userSeq * 4,
  userSeq,
  eventId: String(userSeq),
  userId: 'user',
  type: 'project.updated',
  chatId: null,
  runId: null,
  payload: {},
  createdAt: 0,
});
const hello = (latestUserSeq: number, events: SyncEventEnvelope[] = [], resyncRequired = false): WsIncomingMessage => ({
  kind: 'hello',
  userId: 'user',
  clientId: 'tab',
  buildId: 'build',
  version: 'version',
  latestSeq: latestUserSeq * 4,
  latestUserSeq,
  resyncRequired,
  events,
});
const modernEvent = (sequence: number): WsIncomingMessage => ({ kind: 'event', event: evt(sequence) });
const flush = async () => { await vi.advanceTimersByTimeAsync(0); };

let client: SyncSocketClient | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  TestSocket.instances = [];
  vi.stubGlobal('WebSocket', TestSocket);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: { protocol: 'http:', host: 'local.test' },
    setTimeout, clearTimeout, setInterval,
  }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
});
afterEach(() => {
  client?.stop();
  client = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function observe(extra: Partial<SyncSocketCallbacks> = {}) {
  const timeline: string[] = [];
  const result = {
    onStatusChange: (status) => timeline.push(status),
    onHello: () => timeline.push('hello'),
    onDurableEvent: (event, replay) => timeline.push(`event:${event.userSeq}:${replay ? 'replay' : 'live'}`),
    onResync: vi.fn<SyncSocketCallbacks['onResync']>(),
    onEphemeralEvent: vi.fn(),
    onAuthLost: vi.fn(),
    ...extra,
  } satisfies SyncSocketCallbacks;
  client = new SyncSocketClient(result);
  client.start();
  return { client, timeline, socket: TestSocket.instances[0], callbacks: result };
}

it('does not report connected from an open socket until its hello replay has applied', () => {
  const { socket, timeline, client } = observe();
  expect(timeline).toEqual(['connecting']);
  socket.opened();
  expect(timeline).toEqual(['connecting', 'synchronizing']);
  socket.receive(hello(2, [evt(1), evt(2)]));
  expect(timeline).toEqual(['connecting', 'synchronizing', 'hello', 'event:1:replay', 'event:2:replay', 'connected']);
  socket.receive(modernEvent(3));
  expect(timeline.at(-1)).toBe('event:3:live');
  expect(client.getLastSeq()).toBe(12);
});

it('reports synchronizing through snapshot failure, retry and replay of buffered live events', async () => {
  const first = Promise.withResolvers<{ snapshotUserSeq: number; latestSeq: number }>();
  const retry = Promise.withResolvers<{ snapshotUserSeq: number; latestSeq: number }>();
  const onResync = vi.fn<SyncSocketCallbacks['onResync']>().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
  const { socket, timeline } = observe({ onResync });
  socket.opened();
  socket.receive(hello(4, [], true));
  socket.receive(modernEvent(6));
  socket.receive(modernEvent(5));
  expect(timeline).toEqual(['connecting', 'synchronizing', 'hello']);
  first.reject(new Error('transient'));
  await flush();
  await vi.advanceTimersByTimeAsync(1000);
  expect(onResync).toHaveBeenCalledTimes(2);
  expect(timeline).not.toContain('connected');
  retry.resolve({ snapshotUserSeq: 4, latestSeq: 16 });
  await flush();
  expect(timeline.slice(-3)).toEqual(['event:5:replay', 'event:6:replay', 'connected']);
});

it('keeps a sequence gap distinct from the transport reconnect and only reconnects from the last applied cursor', async () => {
  const { socket, timeline } = observe();
  socket.opened();
  socket.receive(hello(1, [evt(1)]));
  socket.receive(modernEvent(3));
  expect(socket.closeRequest).toEqual({ code: 4000, reason: 'sync_gap' });
  expect(timeline.at(-1)).toBe('synchronizing');
  socket.closed(4000, 'sync_gap');
  expect(timeline.at(-1)).toBe('reconnecting');
  await vi.advanceTimersByTimeAsync(500);
  const second = TestSocket.instances[1];
  expect(second.url).toContain('sinceUserSeq=1');
  second.opened();
  expect(timeline.at(-1)).toBe('synchronizing');
  second.receive(hello(3, [evt(2), evt(3)]));
  expect(timeline.slice(-4)).toEqual(['hello', 'event:2:replay', 'event:3:replay', 'connected']);
});

it('cannot restore readiness or advance a cursor from an interrupted socket or stopped snapshot', async () => {
  const old = Promise.withResolvers<{ snapshotUserSeq: number; latestSeq: number }>();
  const newer = Promise.withResolvers<{ snapshotUserSeq: number; latestSeq: number }>();
  const onResync = vi.fn<SyncSocketCallbacks['onResync']>().mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
  const { socket, timeline, client } = observe({ onResync });
  socket.opened();
  socket.receive(hello(4, [], true));
  const oldSignal = onResync.mock.calls[0][0];
  socket.closed();
  expect(oldSignal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(500);
  const second = TestSocket.instances[1];
  second.opened();
  second.receive(hello(5, [evt(5)]));
  expect(onResync).toHaveBeenCalledTimes(2);
  socket.receive(hello(9, [evt(9)]));
  old.resolve({ snapshotUserSeq: 20, latestSeq: 80 });
  await flush();
  expect(client.getLastSeq()).toBe(0);
  expect(timeline.at(-1)).toBe('hello');
  client.stop();
  const newSignal = onResync.mock.calls[1][0];
  expect(newSignal.aborted).toBe(true);
  newer.resolve({ snapshotUserSeq: 5, latestSeq: 20 });
  await flush();
  expect(timeline.at(-1)).toBe('disconnected');
  expect(timeline).not.toContain('connected');
  expect(client.getLastSeq()).toBe(0);
});

it('does not advertise readiness after a durable replay apply fails', async () => {
  const onDurableEvent = vi.fn<SyncSocketCallbacks['onDurableEvent']>().mockImplementationOnce(() => { throw new Error('projection failed'); });
  const { socket, timeline, client } = observe({ onDurableEvent });
  socket.opened();
  socket.receive(hello(1, [evt(1)]));
  expect(client.getLastSeq()).toBe(0);
  expect(timeline).not.toContain('connected');
  expect(socket.closeRequest).toEqual({ code: 4000, reason: 'sync_replay' });
  socket.closed(4000, 'sync_replay');
  await vi.advanceTimersByTimeAsync(500);
  const second = TestSocket.instances[1];
  second.opened();
  second.receive(hello(1, [evt(1)]));
  expect(client.getLastSeq()).toBe(4);
  expect(timeline.at(-1)).toBe('connected');
});

it('discards late close/auth notifications from the superseded transport', async () => {
  const old = Promise.withResolvers<{ snapshotUserSeq: number; latestSeq: number }>();
  const current = Promise.withResolvers<{ snapshotUserSeq: number; latestSeq: number }>();
  const onResync = vi.fn<SyncSocketCallbacks['onResync']>().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const { socket, timeline, client, callbacks } = observe({ onResync });
  socket.opened();
  socket.receive(hello(9, [], true));
  socket.close();
  client.reconnectNow();
  expect(onResync.mock.calls[0][0].aborted).toBe(true);
  const replacement = TestSocket.instances[1];
  replacement.opened();
  replacement.receive(hello(9, [], true));
  socket.closed(4401, 'superseded socket');
  expect(callbacks.onAuthLost).not.toHaveBeenCalled();
  old.resolve({ snapshotUserSeq: 900, latestSeq: 3600 });
  current.resolve({ snapshotUserSeq: 9, latestSeq: 36 });
  await flush();
  expect(client.getLastSeq()).toBe(36);
  expect(timeline.at(-1)).toBe('connected');
  replacement.closed(4401, 'session revoked');
  expect(timeline.at(-1)).toBe('disconnected');
  expect(callbacks.onAuthLost).toHaveBeenCalledExactlyOnceWith('session revoked');
});

it('waits for legacy hello and preserves newer legacy events across snapshot application', async () => {
  const snapshot = Promise.withResolvers<{ snapshotUserSeq: number; latestSeq: number }>();
  const { socket, timeline, client } = observe({ onResync: () => snapshot.promise });
  socket.opened();
  const legacyHello = { ...hello(4, [], true), latestUserSeq: undefined } as WsIncomingMessage;
  socket.receive(legacyHello);
  socket.receive(modernEvent(5));
  socket.receive(modernEvent(6));
  expect(timeline).toEqual(['connecting', 'synchronizing', 'hello']);
  snapshot.resolve({ snapshotUserSeq: 5, latestSeq: 20 });
  await flush();
  expect(timeline.slice(-2)).toEqual(['event:6:live', 'connected']);
  expect(client.getLastSeq()).toBe(24);
});
