import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logger } from '../core/logging';
import { createWatch, type Watch } from '../electron/main/watch';
import type { Pairing } from '../electron/main/watch/pairing';
import type { WatchAssistant } from '../electron/main/watch/session';
import { timeLine, setupLines, sendAll } from '../electron/main/watch/usb';
import type { WatchConnection, WatchServer } from '../electron/main/watch/server';

const pairing: Pairing = { id: 'lyla-watch-abcdefgh', key: Buffer.alloc(32, 0xab) };
const lines = (name: string, password: string, addresses = ['192.168.1.5']) =>
  setupLines({ name, password }, pairing, 47820, 'MY-PC', addresses);
const hex = (text: string) => Buffer.from(text, 'utf8').toString('hex');

describe('what the watch is sent over USB', () => {
  it('sends the name exactly, spaces and emoji included', () => {
    expect(lines('Big House ', 'password')).toEqual([
      `wifi ${hex('Big House ')} ${hex('password')}`,
      `pair lyla-watch-abcdefgh ${'ab'.repeat(32)} 47820 MY-PC 192.168.1.5`,
    ]);
    expect(lines('😀 café', 'password')[0]).toBe(`wifi ${hex('😀 café')} ${hex('password')}`);
  });

  it('sends "-" for a network without a password', () => {
    expect(lines('Open', '')[0]).toBe(`wifi ${hex('Open')} -`);
  });

  it.each([
    ['', 'password', /name/],
    ['é'.repeat(17), 'password', /name/],
    ['Home', '1234567', /8 to 63/],
    ['Home', 'x'.repeat(64), /8 to 63/],
  ])('refuses %j with a password of its length', (name, password, why) => {
    expect(() => lines(name, password)).toThrow(why);
  });

  it('refuses without a network, and copes with an odd computer name', () => {
    expect(() => lines('Home', 'password', [])).toThrow(/network/);
    expect(setupLines({ name: 'Home', password: '' }, pairing, 1, 'My PC é', ['10.0.0.1'])[1]).toMatch(/ 1 unknown 10\.0\.0\.1$/);
  });

  it('never sends a line the watch would drop', () => {
    const many = Array.from({ length: 12 }, (_, i) => `192.168.100.${100 + i}`);
    for (const line of setupLines({ name: '😀'.repeat(8), password: 'x'.repeat(63) }, { id: 'x'.repeat(40), key: pairing.key }, 47820, 'C'.repeat(63), many)) {
      expect(line.length).toBeLessThanOrEqual(256);
    }
  });

  it("sends this PC's own time", () => {
    expect(timeLine(new Date(2026, 0, 2, 3, 4, 5))).toBe('time 2026-01-02T03:04:05');
  });

  it('stops at the first refusal without repeating what was sent', async () => {
    const send = vi.fn(async (line: string) => (line.startsWith('wifi') ? 'err wifi' : 'ok time'));
    const failed = sendAll(send, ['time x', 'wifi 736563726574 -', 'pair secret']);
    await expect(failed).rejects.toThrow('The watch refused its Wi-Fi details');
    expect(send).toHaveBeenCalledTimes(2);
    await expect(sendAll(async () => '', ['time x'])).rejects.toThrow('The watch did not answer');
    await expect(sendAll(async () => 'err unknown command', ['pair x'])).rejects.toThrow(/newest program/);
  });
});

describe('setting up the watch', () => {
  const WIFI = { wifiName: 'Home ', wifiPassword: 'top secret' };
  let watch: Watch;
  let sent: string[];
  let reply: (line: string) => string;
  let connectWatch: (() => void) | null;
  let pairingNow: () => Pairing | null;
  let enabled: boolean;
  let running: number;
  let logged: string[];
  let startError: Error | null;
  let dropped: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    sent = [];
    logged = [];
    enabled = false;
    running = 0;
    startError = null;
    connectWatch = null;
    dropped = vi.fn();
    reply = (line) => `ok ${line.split(' ')[0]}`;
    for (const level of ['info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation((...parts: unknown[]) => void logged.push(parts.map((p) => (p instanceof Error ? p.message : JSON.stringify(p))).join(' ')));
    }
    const assistant = { on: vi.fn(), off: vi.fn(), watchMissing: () => '', watchGone: vi.fn() } as unknown as WatchAssistant;
    watch = createWatch({
      file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-watch-')), 'watch.bin'),
      box: { encrypt: (s) => Buffer.from(s).reverse(), decrypt: (b) => Buffer.from(b).reverse().toString() },
      assistant,
      enabled: () => enabled,
      setEnabled: (on) => void (enabled = on),
      changed: vi.fn(),
      usb: { find: async () => ({ ports: ['COM3'], wifiName: 'Home ' }), send: async (_port, all) => sendAll(async (line) => (sent.push(line), reply(line)), all) },
      startServer: async (options): Promise<WatchServer> => {
        if (startError) throw startError;
        running++;
        pairingNow = options.pairing;
        connectWatch = () => {
          const link: WatchConnection = { send: vi.fn(), sound: vi.fn(), close: () => link.onClose(), onFrame: () => {}, onClose: () => {} };
          options.onWatch(link);
          dropped.mockImplementation(() => link.onClose());
        };
        return { port: options.port, dropWatch: dropped as () => void, close: async () => void running-- };
      },
      addresses: () => ['192.168.1.5'],
      computer: 'MY-PC',
      connectWaitMs: 60,
    });
  });
  afterEach(async () => {
    await watch.stop();
    vi.restoreAllMocks();
  });

  it('is off and unpaired at first, and finds the watch and the Wi-Fi', async () => {
    await watch.start();
    expect(running).toBe(0);
    expect(await watch.look()).toEqual({ enabled: false, paired: false, connected: false, usb: true, problem: '', missing: '', wifiName: 'Home ' });
  });

  it('sends everything, turns itself on, and says when the watch is there', async () => {
    const done = watch.setup(WIFI);
    await vi.waitFor(() => expect(running).toBe(1));
    expect(sent.map((line) => line.split(' ')[0])).toEqual(['time', 'wifi', 'pair']);
    expect(sent[2]).toContain(pairingNow()!.key.toString('hex'));
    connectWatch!();
    expect(await done).toEqual({ ok: true, message: 'The watch is connected.' });
    expect(watch.status()).toMatchObject({ enabled: true, paired: true, connected: true });
  });

  it('says what to check when the watch does not connect', async () => {
    const result = await watch.setup(WIFI);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/password is right/);
    expect(result.message).toMatch(/2\.4 GHz/);
    expect(result.message).toMatch(/Private/);
    expect(watch.status()).toMatchObject({ enabled: true, paired: true, connected: false });
  });

  it('says so first when it did not connect and the password was left empty', async () => {
    const result = await watch.setup({ ...WIFI, wifiPassword: '' });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/^The Wi-Fi password was empty/);
  });

  it('keeps the old pairing when the watch refuses the new one', async () => {
    void watch.setup(WIFI);
    await vi.waitFor(() => expect(running).toBe(1));
    const before = pairingNow()!.key;
    reply = (line) => (line.startsWith('pair') ? 'err pair' : 'ok');
    expect((await watch.setup(WIFI)).ok).toBe(false);
    expect(pairingNow()!.key.equals(before)).toBe(true);
  });

  it('never repeats a secret', async () => {
    const seen: string[] = [];
    for (const refuse of ['time', 'wifi', 'pair', 'none']) {
      reply = (line) => (line.startsWith(refuse) ? 'err ' + line : 'ok');
      seen.push((await watch.setup(WIFI)).message, JSON.stringify(watch.status()));
    }
    const keys = sent.filter((line) => line.startsWith('pair')).map((line) => line.split(' ')[2]!);
    for (const secret of ['top secret', hex('top secret'), ...keys]) {
      expect(`${seen.join()} ${logged.join()}`).not.toContain(secret);
    }
  });

  it('explains a port that is taken', async () => {
    startError = Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' });
    expect((await watch.setup(WIFI)).message).toMatch(/Another program/);
    expect(watch.status().problem).toMatch(/Another program/);
  });

  it('listens again after a restart, and turns off and on', async () => {
    await watch.setup(WIFI);
    await watch.stop();
    expect(running).toBe(0);
    await watch.start();
    expect(running).toBe(1);
    await watch.setEnabled(false);
    expect([running, enabled]).toEqual([0, false]);
    await watch.setEnabled(true);
    expect([running, enabled]).toEqual([1, true]);
  });

  it('forgets: the watch is cut off, on both sides', async () => {
    const done = watch.setup(WIFI);
    await vi.waitFor(() => expect(running).toBe(1));
    connectWatch!();
    await done;
    const result = await watch.forget();
    expect(sent.at(-1)).toBe('unpair');
    expect(result).toEqual({ ok: true, message: 'The watch is forgotten.' });
    expect(watch.status()).toMatchObject({ enabled: false, paired: false, connected: false });
    expect(running).toBe(0);
  });

  it('says so when the Wi-Fi password is still on the watch', async () => {
    void watch.setup(WIFI);
    await vi.waitFor(() => expect(running).toBe(1));
    reply = () => '';
    expect((await watch.forget()).message).toMatch(/still holds your Wi-Fi password/);
    expect(watch.status().paired).toBe(false);
  });
});
