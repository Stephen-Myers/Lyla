import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EventEmitter from 'eventemitter3';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { mergeConfig } from '../config/defaults';
import { newPairing, PairingStore, type Pairing } from '../electron/main/watch/pairing';
import { isPrivateAddress, startWatchServer, type WatchConnection, type WatchServer } from '../electron/main/watch/server';
import { WatchSession, type WatchAssistant } from '../electron/main/watch/session';
import type { Frame, FromWatch, ToWatch } from '../shared/watchLink';

/** The watch's half of a frame. */
function framed(kind: number, body: Buffer | string): Buffer {
  const content = Buffer.from(body as string);
  const head = Buffer.alloc(5);
  head.writeUInt32LE(content.length + 1);
  head[4] = kind;
  return Buffer.concat([head, content]);
}
const say = (message: unknown) => framed(1, JSON.stringify(message));
const HELLO = say({ type: 'hello', version: 1 });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('pairing', () => {
  const box = { encrypt: (s: string) => Buffer.from(s, 'utf8').reverse(), decrypt: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
  let file: string;
  beforeEach(() => (file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-pair-')), 'watch-pairing.bin')));

  it('makes a new secret each time and finds it again', () => {
    const store = new PairingStore(file, box);
    expect(store.load()).toBeNull();
    const first = newPairing();
    store.save(first);
    expect(first.id).toMatch(/^lyla-watch-[A-Za-z0-9]{8}$/);
    expect(first.key).toHaveLength(32);
    expect(new PairingStore(file, box).load()).toEqual(first);
    const second = newPairing();
    store.save(second);
    expect(second.key.equals(first.key)).toBe(false);
    expect(store.load()).toEqual(second);
  });

  it('never writes the secret as it is', () => {
    const pairing = newPairing();
    const { key } = pairing;
    new PairingStore(file, box).save(pairing);
    const saved = fs.readFileSync(file);
    expect(saved.includes(key)).toBe(false);
    expect(saved.toString('latin1')).not.toContain(key.toString('hex'));
  });

  it('forgets, and treats a damaged file as not paired', () => {
    const store = new PairingStore(file, box);
    store.save(newPairing());
    store.forget();
    expect(store.load()).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
    for (const bad of ['rubbish', '{"id":"x","key":"00"}']) {
      fs.writeFileSync(file, box.encrypt(bad));
      expect(new PairingStore(file, box).load()).toBeNull();
    }
  });
});

describe('who may connect', () => {
  it.each(['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.247', '169.254.3.4', '127.0.0.1', '::1', 'fe80::1', 'fd00::5', '::ffff:192.168.1.2'])(
    'allows %s',
    (address) => expect(isPrivateAddress(address)).toBe(true),
  );
  it.each(['8.8.8.8', '172.32.0.1', '192.169.0.1', '100.64.0.1', '2001:db8::1', '::ffff:8.8.8.8', '', 'nonsense'])('refuses %j', (address) =>
    expect(isPrivateAddress(address)).toBe(false),
  );
});

describe('the connection', () => {
  const pairing: Pairing = { id: 'lyla-watch-abcdefgh', key: Buffer.alloc(32, 7) };
  let current: Pairing | null;
  let server: WatchServer;
  let watches: Array<{ link: WatchConnection; frames: Frame[]; closed: boolean }>;
  const clients: net.Socket[] = [];

  beforeEach(async () => {
    current = pairing;
    watches = [];
    server = await startWatchServer({
      port: 0,
      pairing: () => current,
      onWatch: (link) => {
        const seen = { link, frames: [] as Frame[], closed: false };
        link.onFrame = (f) => seen.frames.push(f);
        link.onClose = () => (seen.closed = true);
        watches.push(seen);
      },
      times: { handshake: 250, hello: 150, silence: 250 },
    });
  });
  afterEach(async () => {
    for (const c of clients.splice(0)) c.destroy();
    await server.close();
  });

  /** Resolves with the socket once connected, or null if refused. */
  function connect(options: { key?: Buffer; id?: string; ciphers?: string } = {}): Promise<tls.TLSSocket | null> {
    return new Promise((resolve) => {
      const socket = tls.connect({
        host: '127.0.0.1',
        port: server.port,
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.2',
        ciphers: options.ciphers ?? 'ECDHE-PSK-AES128-CBC-SHA',
        checkServerIdentity: () => undefined,
        pskCallback: () => ({ psk: options.key ?? pairing.key, identity: options.id ?? pairing.id }),
      });
      clients.push(socket);
      socket.on('secureConnect', () => resolve(socket));
      socket.on('error', () => resolve(null));
      socket.on('close', () => resolve(null));
    });
  }
  const closes = (socket: net.Socket) => new Promise<void>((r) => (socket.destroyed ? r() : socket.once('close', () => r())));

  it('accepts the paired watch and passes on what it says', async () => {
    const socket = (await connect())!;
    expect(socket.getCipher().name).toBe('ECDHE-PSK-AES128-CBC-SHA');
    socket.write(Buffer.concat([HELLO, say({ type: 'listen' }), framed(2, Buffer.from([1, 2]))]));
    await vi.waitFor(() => expect(watches[0]?.frames).toEqual([{ message: { type: 'listen' } }, { sound: new Uint8Array([1, 2]) }]));
    const got: Buffer[] = [];
    socket.on('data', (d) => got.push(d));
    watches[0]!.link.send({ type: 'done', turn: 3 });
    watches[0]!.link.sound(new Uint8Array([5, 6]));
    await vi.waitFor(() => expect(Buffer.concat(got)).toEqual(Buffer.concat([say({ type: 'done', turn: 3 }), framed(2, Buffer.from([5, 6]))])));
  });

  it.each([
    ['a wrong key', { key: Buffer.alloc(32, 8) }],
    ['an unknown name', { id: 'lyla-watch-someone' }],
    ['no cipher in common', { ciphers: 'ECDHE-RSA-AES128-GCM-SHA256' }],
  ])('refuses %s', async (_why, options) => {
    expect(await connect(options)).toBeNull();
    expect(watches).toHaveLength(0);
  });

  it('refuses everyone when nothing is paired', async () => {
    current = null;
    expect(await connect()).toBeNull();
  });

  it('answers pings and stays open while they come', async () => {
    const socket = (await connect())!;
    const got: Buffer[] = [];
    socket.on('data', (d) => got.push(d));
    socket.write(HELLO);
    for (let i = 0; i < 5; i++) {
      socket.write(say({ type: 'ping' }));
      await wait(100);
    }
    expect(watches[0]!.closed).toBe(false);
    expect(Buffer.concat(got)).toEqual(Buffer.concat(Array.from({ length: 5 }, () => say({ type: 'pong' }))));
  });

  it('closes a watch that goes silent, and tells the session', async () => {
    const socket = (await connect())!;
    socket.write(HELLO);
    await vi.waitFor(() => expect(watches).toHaveLength(1));
    await closes(socket);
    await vi.waitFor(() => expect(watches[0]!.closed).toBe(true));
  });

  it('closes a connection that never says hello, or says something else first', async () => {
    await closes((await connect())!);
    const rude = (await connect())!;
    rude.write(say({ type: 'listen' }));
    await closes(rude);
    const other = (await connect())!;
    other.write(say({ type: 'hello', version: 99 }));
    await closes(other);
    expect(watches).toHaveLength(0);
  });

  it('closes on rubbish', async () => {
    const socket = (await connect())!;
    socket.write(HELLO);
    await vi.waitFor(() => expect(watches).toHaveLength(1));
    socket.write(framed(9, 'x'));
    await closes(socket);
    await vi.waitFor(() => expect(watches[0]!.closed).toBe(true));
  });

  it('lets the paired watch in while others connect and say nothing', async () => {
    const silent = Array.from({ length: 10 }, () => net.connect({ port: server.port, host: '127.0.0.1', localAddress: '127.0.0.2' }));
    clients.push(...silent);
    for (const s of silent) s.on('error', () => {});
    await wait(40);
    const waiting = () => silent.filter((s) => !s.destroyed).length;
    expect(waiting()).toBeGreaterThan(0);
    expect(waiting()).toBeLessThanOrEqual(4);
    expect(await connect()).not.toBeNull();
    expect(waiting()).toBeGreaterThan(0); // they were still there
  });

  it('believes a new connection over the old one', async () => {
    const first = (await connect())!;
    first.write(HELLO);
    await vi.waitFor(() => expect(watches).toHaveLength(1));
    const second = (await connect())!;
    expect(watches[0]!.closed).toBe(false);
    second.write(HELLO);
    await closes(first);
    await vi.waitFor(() => expect(watches).toHaveLength(2));
    expect(watches.map((w) => w.closed)).toEqual([true, false]);
    server.dropWatch();
    await closes(second);
  });
});

describe('one connected watch', () => {
  class FakeAssistant extends EventEmitter {
    calls: unknown[][] = [];
    hearFromWatch = async (pcm: Uint8Array, options: { voice: boolean }) => void this.calls.push(['hear', pcm.length, options.voice]);
    watchListening = (on: boolean) => void this.calls.push(['listening', on]);
    watchGone = () => void this.calls.push(['gone']);
    watchMissing = () => 'voice' as const;
    playbackIdle = (from: string) => void this.calls.push(['idle', from]);
    abortActive = () => void this.calls.push(['abort']);
    resolveConfirm = (id: string, ok: boolean) => void this.calls.push(['confirm', id, ok]);
  }
  function session() {
    const sent: Array<ToWatch | { sound: number }> = [];
    const link: WatchConnection = {
      send: (m) => void sent.push(m),
      sound: (pcm) => void sent.push({ sound: pcm.length / 2 }),
      close: vi.fn(() => link.onClose()),
      onFrame: () => {},
      onClose: () => {},
    };
    const assistant = new FakeAssistant();
    new WatchSession(link, assistant as unknown as WatchAssistant);
    const tell = (message: FromWatch) => link.onFrame({ message });
    const hear = (samples: number) => link.onFrame({ sound: new Uint8Array(samples * 2) });
    const ask = (turn: number) => {
      tell({ type: 'ask', turn, samples: 8000, voice: true });
      for (let i = 0; i < 4; i++) hear(2000);
    };
    const speak = (text: string, samples: number, to = 'watch') =>
      assistant.emit('speak', { mimeType: 'audio/pcm;rate=16000', base64: Buffer.alloc(samples * 2).toString('base64'), text, to });
    return { sent, link, assistant, calls: assistant.calls, tell, hear, ask, speak };
  }
  const sounds = (sent: Array<ToWatch | { sound: number }>) => sent.reduce((n, m) => n + ('sound' in m ? m.sound : 0), 0);

  it('goes through a whole turn in order', () => {
    const { sent, calls, tell, ask, speak, assistant } = session();
    expect(sent).toEqual([{ type: 'welcome', version: 1, missing: 'voice' }]);
    tell({ type: 'listen' });
    assistant.hearFromWatch = async (pcm, o) => {
      expect(sent.at(-1)).toEqual({ type: 'accepted', turn: 4 });
      calls.push(['hear', pcm.length, o.voice]);
    };
    ask(4);
    expect(calls).toEqual([['listening', true], ['hear', 16000, true]]);
    sent.length = 0;
    assistant.emit('state', 'thinking');
    assistant.emit('state', 'warning');
    speak('[laughs] Hi there.', 1000);
    tell({ type: 'played', turn: 4, samples: 400 });
    expect(calls).toHaveLength(2);
    tell({ type: 'played', turn: 4, samples: 1000 });
    expect(calls.at(-1)).toEqual(['idle', 'watch']);
    assistant.emit('watchDone');
    expect(sent).toEqual([
      { type: 'state', turn: 4, state: 'thinking' },
      { type: 'say', turn: 4, text: 'Hi there.', mood: 'happy', samples: 1000 },
      { sound: 1000 },
      { type: 'done', turn: 4 },
    ]);
  });

  it('keeps at most ten seconds ahead of what was played', () => {
    const { sent, tell, ask, speak, calls } = session();
    ask(1);
    speak('A very long sentence.', 480000);
    expect(sounds(sent)).toBe(160000);
    tell({ type: 'played', turn: 1, samples: 8000 });
    expect(sounds(sent)).toBe(168000);
    for (let at = 16000; at <= 480000; at += 8000) tell({ type: 'played', turn: 1, samples: at });
    expect(sounds(sent)).toBe(480000);
    expect(calls.filter(([what]) => what === 'idle')).toHaveLength(1);
  });

  it('shares the sound of a sentence that is too long for the screen', () => {
    const { sent, ask, speak } = session();
    ask(1);
    speak(`${'word '.repeat(50)}end.`, 10001);
    const says = sent.filter((m) => 'type' in m && m.type === 'say') as Array<Extract<ToWatch, { type: 'say' }>>;
    expect(says).toHaveLength(3);
    expect(says.every((m) => m.text.length <= 90 && m.samples > 1000)).toBe(true);
    expect(says.reduce((n, m) => n + m.samples, 0)).toBe(10001);
    expect(sounds(sent)).toBe(10001);
  });

  it('sends words without sound, then done', () => {
    const { sent, ask, assistant } = session();
    ask(1);
    assistant.emit('speak', { mimeType: '', base64: '', text: 'Just words.', to: 'watch' });
    assistant.emit('watchNote', 'x'.repeat(400));
    assistant.emit('watchDone');
    expect(sent.slice(2)).toEqual([
      { type: 'say', turn: 1, text: 'Just words.', mood: '', samples: 0 },
      { type: 'note', turn: 1, text: 'x'.repeat(300) },
      { type: 'done', turn: 1 },
    ]);
  });

  it('sends nothing left over from a turn that was cut off', () => {
    const { sent, tell, ask, speak, assistant } = session();
    ask(1);
    speak('A very long sentence.', 480000);
    assistant.emit('watchDone');
    expect(sent.at(-1)).toEqual({ type: 'done', turn: 1 });
    ask(2);
    sent.length = 0;
    tell({ type: 'played', turn: 1, samples: 160000 });
    speak('New.', 500);
    expect(sent).toEqual([{ type: 'say', turn: 2, text: 'New.', mood: '', samples: 500 }, { sound: 500 }]);
  });

  it('leaves what belongs to the PC alone', () => {
    const { sent, assistant, speak, ask } = session();
    sent.length = 0;
    speak('For the PC.', 100, 'pc');
    assistant.emit('state', 'thinking');
    assistant.emit('confirm', { id: 'p', message: 'PC?', from: 'pc' });
    assistant.emit('confirmClosed', 'p');
    expect(sent).toEqual([]);
    ask(1);
    assistant.emit('watchDone');
    sent.length = 0;
    assistant.emit('state', 'speaking');
    expect(sent).toEqual([]);
  });

  it('never passes on half a question', () => {
    const { tell, hear, link, calls } = session();
    tell({ type: 'ask', turn: 1, samples: 8000, voice: true });
    hear(2000);
    tell({ type: 'stop' });
    // Nothing of the watch's was being answered, so a reply going on for the PC is left alone.
    expect(calls).toEqual([['listening', false]]);
    tell({ type: 'ask', turn: 2, samples: 8000, voice: true });
    hear(2000);
    link.onClose();
    expect(calls.some(([what]) => what === 'hear')).toBe(false);
    expect(calls.at(-1)).toEqual(['gone']);
  });

  it('stops its own reply when told to', () => {
    const { ask, tell, calls } = session();
    ask(1);
    tell({ type: 'stop' });
    expect(calls.at(-1)).toEqual(['abort']);
  });

  it('stops a reply still going when the next question starts', () => {
    const { ask, tell, calls } = session();
    ask(1);
    tell({ type: 'ask', turn: 2, samples: 8000, voice: false });
    expect(calls.at(-1)).toEqual(['abort']);
  });

  it('hangs up on sound that was not asked for, too much of it, or more played than sent', () => {
    const uninvited = session();
    uninvited.hear(10);
    expect(uninvited.link.close).toHaveBeenCalled();
    const tooMuch = session();
    tooMuch.tell({ type: 'ask', turn: 1, samples: 8000, voice: true });
    tooMuch.hear(8001);
    expect(tooMuch.link.close).toHaveBeenCalled();
    expect(tooMuch.calls.some(([what]) => what === 'hear')).toBe(false);
    const boastful = session();
    boastful.ask(1);
    boastful.tell({ type: 'played', turn: 1, samples: 1 });
    expect(boastful.link.close).toHaveBeenCalled();
  });

  it('asks for confirmation on the watch, and passes on one answer to it', () => {
    const { sent, ask, assistant, tell, calls } = session();
    ask(1);
    sent.length = 0;
    assistant.emit('confirm', { id: 'a', message: 'Delete it?', from: 'watch' });
    assistant.emit('confirm', { id: 'b', message: 'y'.repeat(301), from: 'watch' });
    expect(sent).toEqual([
      { type: 'confirm', id: 'a', message: 'Delete it?', whole: true },
      { type: 'confirm', id: 'b', message: 'y'.repeat(300), whole: false },
    ]);
    tell({ type: 'answer', id: 'zzz', accepted: true });
    // What wasn't shown in full can't be agreed to.
    tell({ type: 'answer', id: 'b', accepted: true });
    tell({ type: 'answer', id: 'a', accepted: true });
    assistant.emit('confirmClosed', 'a');
    tell({ type: 'answer', id: 'a', accepted: true });
    expect(calls.filter(([what]) => what === 'confirm')).toEqual([['confirm', 'a', true]]);
    expect(sent.at(-1)).toEqual({ type: 'closed', id: 'a' });
  });

  it('lets go of the assistant when the watch leaves', () => {
    const { link, assistant, sent, calls } = session();
    link.onClose();
    link.onClose();
    expect(calls).toEqual([['gone']]);
    expect(assistant.eventNames()).toEqual([]);
    sent.length = 0;
    assistant.emit('watchDone');
    expect(sent).toEqual([]);
  });
});

describe('the watch setting', () => {
  it('is off until turned on, and survives other settings being saved', () => {
    expect(mergeConfig({}).watch).toEqual({ enabled: false });
    expect(mergeConfig({ watch: { enabled: true } }).watch).toEqual({ enabled: true });
    expect(mergeConfig({ watch: { enabled: 'yes', key: 'x' } as never }).watch).toEqual({ enabled: false });
  });
});
