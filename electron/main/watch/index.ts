/** The watch as Lyla's settings see it: setting it up, turning the link on and off, and how it is doing. */
import { logger } from '../../../core/logging';
import type { WatchDetails, WatchResult, WatchStatus } from '../../../shared/types';
import { LINK_PORT } from '../../../shared/watchLink';
import { newPairing, PairingStore } from './pairing';
import type { WatchConnection, WatchServer } from './server';
import { WatchSession, type WatchAssistant } from './session';
import { setupLines, timeLine, type WatchUsb } from './usb';

export interface WatchDeps {
  /** Where the pairing is kept, and what encrypts it. */
  file: string;
  box: ConstructorParameters<typeof PairingStore>[1];
  assistant: WatchAssistant;
  enabled(): boolean;
  setEnabled(on: boolean): void;
  changed(status: WatchStatus): void;
  usb: WatchUsb;
  startServer: typeof import('./server').startWatchServer;
  /** This PC's addresses on private networks. */
  addresses(): string[];
  computer: string;
  connectWaitMs?: number;
}

export interface Watch {
  start(): Promise<void>;
  stop(): Promise<void>;
  status(): WatchStatus;
  /** The status, and what only Windows knows. Takes about a second. */
  look(): Promise<WatchDetails>;
  setEnabled(on: boolean): Promise<void>;
  setup(wifi: { wifiName: string; wifiPassword: string }): Promise<WatchResult>;
  forget(): Promise<WatchResult>;
}

const NOT_CONNECTED =
  "The watch has its settings, but it hasn't connected yet. Check that the Wi-Fi password is right, it is a 2.4 GHz Wi-Fi, " +
  'Windows has it set to Private, and Lyla is allowed through the Windows firewall on private networks.';
const NO_PASSWORD =
  "The Wi-Fi password was empty, and the watch hasn't connected. If your Wi-Fi has a password, type it below and set up again.";

export function createWatch(deps: WatchDeps): Watch {
  const store = new PairingStore(deps.file, deps.box);
  let server: WatchServer | null = null;
  let connected = false;
  let usb = false;
  let problem = '';
  let arrived: (() => void) | null = null;

  const status = (): WatchStatus => ({ enabled: deps.enabled(), paired: store.load() !== null, connected, usb, problem });
  const changed = () => deps.changed(status());

  function onWatch(link: WatchConnection): void {
    new WatchSession(link, deps.assistant);
    const close = link.onClose;
    link.onClose = () => {
      close();
      connected = false;
      changed();
    };
    connected = true;
    arrived?.();
    changed();
  }

  async function stop(): Promise<void> {
    const old = server;
    server = null;
    old?.dropWatch();
    await old?.close();
    connected = false;
  }

  async function start(): Promise<void> {
    if (server || !deps.enabled() || !store.load()) return;
    problem = '';
    try {
      server = await deps.startServer({ port: LINK_PORT, pairing: () => store.load(), onWatch });
    } catch (error) {
      const taken = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      problem = taken ? `Another program is using port ${LINK_PORT}, which the watch needs.` : 'Lyla could not start listening for the watch.';
      logger.error('watch', 'Could not listen', error);
    }
  }

  async function onlyPort(): Promise<string> {
    const { ports } = await deps.usb.find();
    usb = ports.length > 0;
    if (ports.length > 1) throw new Error('More than one watch or board is plugged in. Unplug the others.');
    if (!ports.length) throw new Error('Plug the watch into this PC with its USB cable, and wake it with its button.');
    return ports[0]!;
  }

  // One at a time: two setups at once would leave the PC and the watch with different secrets.
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = last.then(work, work);
    last = next.catch(() => {});
    return next;
  }

  const failed = (error: unknown): WatchResult => ({
    ok: false,
    message: error instanceof Error ? error.message : 'That did not work.',
  });

  return {
    start: () => inTurn(start),
    stop: () => inTurn(stop),
    status,
    async look() {
      const found = await deps.usb.find();
      usb = found.ports.length > 0;
      return { ...status(), missing: deps.assistant.watchMissing(), wifiName: found.wifiName };
    },
    setEnabled: (on) =>
      inTurn(async () => {
        deps.setEnabled(on);
        await (on ? start() : stop());
        changed();
      }),
    setup: ({ wifiName, wifiPassword }) =>
      inTurn(async () => {
        try {
          const pairing = newPairing();
          const lines = setupLines({ name: wifiName, password: wifiPassword }, pairing, LINK_PORT, deps.computer, deps.addresses());
          await deps.usb.send(await onlyPort(), [timeLine(new Date()), ...lines]);
          // Only now, so that a watch that already works keeps working when this fails.
          store.save(pairing);
          await stop();
          deps.setEnabled(true);
          const here = new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(false), deps.connectWaitMs ?? 30_000);
            arrived = () => {
              clearTimeout(timer);
              resolve(true);
            };
          });
          await start();
          changed();
          if (problem) return { ok: false, message: problem };
          if (await here) return { ok: true, message: 'The watch is connected.' };
          return { ok: false, message: wifiPassword ? NOT_CONNECTED : NO_PASSWORD };
        } catch (error) {
          return failed(error);
        } finally {
          arrived = null;
        }
      }),
    forget: () =>
      inTurn(async () => {
        try {
          await stop();
          store.forget();
          deps.setEnabled(false);
          problem = '';
          try {
            await deps.usb.send(await onlyPort(), ['unpair']);
          } catch {
            return {
              ok: true,
              message:
                'The watch is forgotten and can no longer connect, but it still holds your Wi-Fi password. ' +
                'To clear that too, plug it in and press Forget again.',
            };
          }
          return { ok: true, message: 'The watch is forgotten.' };
        } catch (error) {
          return failed(error);
        } finally {
          changed();
        }
      }),
  };
}
