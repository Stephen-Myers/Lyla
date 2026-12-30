/** Listens for the paired watch. Everything that arrives is untrusted until the pairing key has proved itself. */
import net from 'node:net';
import tls from 'node:tls';
import { logger } from '../../../core/logging';
import { encodeMessage, encodeSound, FrameReader, LINK_VERSION, type Frame, type ToWatch } from '../../../shared/watchLink';
import type { Pairing } from './pairing';

export interface WatchConnection {
  send(message: ToWatch): void;
  /** 16 kHz 16-bit mono. */
  sound(pcm: Uint8Array): void;
  close(): void;
  onFrame: (frame: Frame) => void;
  onClose: () => void;
}

export interface WatchServer {
  port: number;
  dropWatch(): void;
  close(): Promise<void>;
}

const CIPHERS = 'ECDHE-PSK-AES128-CBC-SHA:ECDHE-PSK-CHACHA20-POLY1305';
/** Connections that haven't proved who they are. */
const MAX_WAITING = 12;
/** From one address, so that a single device can't keep the watch out. */
const MAX_WAITING_EACH = 3;

const PRIVATE = new net.BlockList();
for (const [address, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['127.0.0.0', 8]] as const) {
  PRIVATE.addSubnet(address, bits, 'ipv4');
}
PRIVATE.addAddress('::1', 'ipv6');
PRIVATE.addSubnet('fe80::', 10, 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');

/** Whether an address belongs to a home or office network rather than the internet. */
export function isPrivateAddress(address: string): boolean {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
  const version = net.isIP(plain);
  return version !== 0 && PRIVATE.check(plain, version === 4 ? 'ipv4' : 'ipv6');
}

export function startWatchServer(options: {
  port: number;
  pairing: () => Pairing | null;
  onWatch: (link: WatchConnection) => void;
  times?: { handshake: number; hello: number; silence: number };
}): Promise<WatchServer> {
  const times = options.times ?? { handshake: 5000, hello: 3000, silence: 5000 };
  const all = new Set<net.Socket>();
  const waiting = new Map<string, NodeJS.Timeout>();
  let current: WatchConnection | null = null;

  const secure = tls.createServer({
    ciphers: CIPHERS,
    minVersion: 'TLSv1.2',
    maxVersion: 'TLSv1.2',
    pskCallback: (_socket, id) => {
      const pairing = options.pairing();
      return pairing && id === pairing.id ? pairing.key : null;
    },
  });
  secure.on('tlsClientError', (_error, socket) => socket.destroy());
  secure.on('secureConnection', (socket) => {
    const place = placeOf(socket);
    clearTimeout(waiting.get(place));
    waiting.delete(place);
    talk(socket);
  });

  function talk(socket: tls.TLSSocket): void {
    const reader = new FrameReader();
    let greeted = false;
    let over = false;
    /** At once rather than when the socket gets round to it, so an old session never outlives a new one. */
    const end = () => {
      if (over) return;
      over = true;
      socket.destroy();
      clearTimeout(timer);
      if (current === link) current = null;
      if (greeted) link.onClose();
    };
    let timer = setTimeout(() => socket.destroy(), times.hello);
    const link: WatchConnection = {
      send: (message) => {
        if (!socket.destroyed) socket.write(encodeMessage(message));
      },
      sound: (pcm) => {
        if (socket.destroyed) return;
        for (const frame of encodeSound(pcm)) socket.write(frame);
      },
      close: end,
      onFrame: () => {},
      onClose: () => {},
    };
    const receive = (frame: Frame) => {
      if (greeted) {
        if ('message' in frame && frame.message.type === 'ping') link.send({ type: 'pong' });
        else link.onFrame(frame);
        return;
      }
      if (!('message' in frame) || frame.message.type !== 'hello' || frame.message.version !== LINK_VERSION) {
        logger.warn('watch', 'The watch speaks another version; put the newest program on it');
        socket.destroy();
        return;
      }
      greeted = true;
      // After a dropped connection this PC may not have noticed yet, so the newest one is the real one.
      current?.close();
      current = link;
      options.onWatch(link);
    };
    socket.setNoDelay(true);
    socket.on('data', (bytes) => {
      if (greeted) {
        clearTimeout(timer);
        timer = setTimeout(() => socket.destroy(), times.silence);
      }
      try {
        for (const frame of reader.push(bytes)) {
          if (socket.destroyed) return;
          const before = greeted;
          receive(frame);
          if (greeted && !before) {
            clearTimeout(timer);
            timer = setTimeout(() => socket.destroy(), times.silence);
          }
        }
      } catch (error) {
        logger.warn('watch', 'Closed the connection', error instanceof Error ? error.message : 'unknown problem');
        socket.destroy();
      }
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', end);
  }

  // A plain listener in front, so strangers are turned away before any encryption work.
  const door = net.createServer((socket) => {
    all.add(socket);
    socket.on('error', () => socket.destroy());
    const place = placeOf(socket);
    socket.on('close', () => {
      all.delete(socket);
      clearTimeout(waiting.get(place));
      waiting.delete(place);
    });
    const from = place.slice(0, place.lastIndexOf('|') + 1);
    const same = [...waiting.keys()].filter((other) => other.startsWith(from)).length;
    if (!isPrivateAddress(socket.remoteAddress ?? '') || waiting.size >= MAX_WAITING || same >= MAX_WAITING_EACH) {
      socket.destroy();
      return;
    }
    waiting.set(place, setTimeout(() => socket.destroy(), times.handshake));
    secure.emit('connection', socket);
  });

  return new Promise((resolve, reject) => {
    door.once('error', reject);
    door.listen(options.port, () => {
      door.off('error', reject);
      door.on('error', (error) => logger.error('watch', 'The watch link stopped', error));
      resolve({
        port: (door.address() as net.AddressInfo).port,
        dropWatch: () => current?.close(),
        close: () =>
          new Promise((done) => {
            door.close(() => done());
            for (const socket of all) socket.destroy();
          }),
      });
    });
  });
}

const placeOf = (socket: net.Socket) => `${socket.remoteAddress}|${socket.remotePort}`;
