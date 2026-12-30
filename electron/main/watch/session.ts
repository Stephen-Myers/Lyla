/** One connected watch: turns its messages into calls on the assistant, and her replies into messages. */
import type { LylaAssistant } from '../../../core/assistant';
import { logger } from '../../../core/logging';
import { moodFromText } from '../../../shared/avatar';
import type { AssistantState, SpeakPayload, TurnFrom } from '../../../shared/types';
import { stripVoiceTags } from '../../../shared/voiceTags';
import { LINK_VERSION, MAX_TEXT, splitText, type Frame, type FromWatch, type ToWatch } from '../../../shared/watchLink';
import type { WatchConnection } from './server';

export type WatchAssistant = Pick<
  LylaAssistant,
  'on' | 'off' | 'hearFromWatch' | 'watchListening' | 'watchGone' | 'watchMissing' | 'playbackIdle' | 'abortActive' | 'resolveConfirm'
>;

/** Sound sent but not yet played: ten seconds, a little less than the watch can hold. */
const AHEAD = 160000;
/** What fits on the watch under her face while she says it. Words without a voice can be scrolled. */
const MAX_CAPTION = 90;

type Ask = Extract<FromWatch, { type: 'ask' }>;

export class WatchSession {
  private open = true;
  /** The question now arriving. */
  private asking: { ask: Ask; parts: Uint8Array[]; got: number } | null = null;
  /** The turn she is working on. */
  private turn: number | null = null;
  private queue: Array<ToWatch | Uint8Array> = [];
  private sent = 0;
  private played = 0;
  private lastState = '';
  /** Confirmations open on the watch, and whether they were shown in full. */
  private confirms = new Map<string, boolean>();

  constructor(
    private link: WatchConnection,
    private assistant: WatchAssistant,
  ) {
    link.onFrame = (frame) => this.receive(frame);
    link.onClose = () => this.close();
    assistant.on('speak', this.onSpeak);
    assistant.on('state', this.onState);
    assistant.on('confirm', this.onConfirm);
    assistant.on('confirmClosed', this.onConfirmClosed);
    assistant.on('watchNote', this.onNote);
    assistant.on('watchDone', this.onDone);
    link.send({ type: 'welcome', version: LINK_VERSION, missing: assistant.watchMissing() });
  }

  private close(): void {
    if (!this.open) return;
    this.open = false;
    this.assistant.off('speak', this.onSpeak);
    this.assistant.off('state', this.onState);
    this.assistant.off('confirm', this.onConfirm);
    this.assistant.off('confirmClosed', this.onConfirmClosed);
    this.assistant.off('watchNote', this.onNote);
    this.assistant.off('watchDone', this.onDone);
    this.assistant.watchGone();
  }

  private receive(frame: Frame): void {
    if ('sound' in frame) {
      this.receiveSound(frame.sound);
      return;
    }
    const message = frame.message;
    switch (message.type) {
      case 'listen':
        this.asking = null;
        this.assistant.watchListening(true);
        break;
      case 'stop':
        this.asking = null;
        this.assistant.watchListening(false);
        // `listen` already stopped what was going on then. Anything since is only the watch's to stop if it asked for it.
        if (this.turn !== null) this.assistant.abortActive('Stopped from the watch');
        break;
      case 'ask':
        if (this.turn !== null) this.assistant.abortActive('Interrupted');
        this.asking = { ask: message, parts: [], got: 0 };
        break;
      case 'played':
        this.receivePlayed(message.turn, message.samples);
        break;
      case 'answer': {
        const whole = this.confirms.get(message.id);
        // What wasn't shown in full can only be declined there.
        if (whole === undefined || (message.accepted && !whole)) return;
        this.assistant.resolveConfirm(message.id, message.accepted);
        break;
      }
      default:
        this.hangUp('an unexpected message');
    }
  }

  private receiveSound(sound: Uint8Array): void {
    const asking = this.asking;
    if (!asking) return this.hangUp('sound it had not announced');
    asking.parts.push(sound);
    asking.got += sound.length / 2;
    if (asking.got > asking.ask.samples) return this.hangUp('more sound than it had announced');
    if (asking.got < asking.ask.samples) return;

    this.asking = null;
    this.turn = asking.ask.turn;
    this.queue = [];
    this.sent = this.played = 0;
    this.lastState = '';
    // First, so the watch knows the question arrived and never sends it again.
    this.link.send({ type: 'accepted', turn: this.turn });
    void this.assistant
      .hearFromWatch(Buffer.concat(asking.parts), { voice: asking.ask.voice })
      .catch((error: unknown) => logger.error('watch', 'The turn failed', error));
  }

  private receivePlayed(turn: number, samples: number): void {
    if (turn !== this.turn) return;
    if (samples > this.sent) return this.hangUp('more played than it was sent');
    if (samples <= this.played) return;
    this.played = samples;
    this.pump();
    if (this.played === this.sent && !this.queue.length) this.assistant.playbackIdle('watch');
  }

  /** Sends what is waiting, without getting too far ahead of what has been heard. */
  private pump(): void {
    while (this.queue.length) {
      const next = this.queue[0]!;
      if (!(next instanceof Uint8Array)) {
        this.link.send(next);
        this.queue.shift();
        continue;
      }
      const room = AHEAD - (this.sent - this.played);
      if (room <= 0) return;
      const now = next.subarray(0, room * 2);
      this.link.sound(now);
      this.sent += now.length / 2;
      if (now.length < next.length) this.queue[0] = next.subarray(now.length);
      else this.queue.shift();
    }
  }

  private onSpeak = (payload: SpeakPayload): void => {
    if (payload.to !== 'watch' || this.turn === null) return;
    const bytes = Buffer.from(payload.base64, 'base64');
    const samples = Math.floor(bytes.length / 2);
    const mood = moodFromText(payload.text) ?? '';
    const parts = splitText(stripVoiceTags(payload.text), samples ? MAX_CAPTION : MAX_TEXT);
    if (!parts.length) parts.push('');
    // Each part of a long sentence gets its share of the sound, so the words change while she speaks.
    const letters = parts.reduce((n, part) => n + part.length, 0) || 1;
    let from = 0;
    let lettersSoFar = 0;
    for (const [index, text] of parts.entries()) {
      lettersSoFar += text.length;
      const to = index === parts.length - 1 ? samples : Math.floor((samples * lettersSoFar) / letters);
      this.queue.push({ type: 'say', turn: this.turn, text, mood, samples: to - from });
      if (to > from) this.queue.push(bytes.subarray(from * 2, to * 2));
      from = to;
    }
    this.pump();
  };

  private onState = (state: AssistantState): void => {
    if (this.turn === null || state === this.lastState) return;
    if (state !== 'thinking' && state !== 'working' && state !== 'speaking') return;
    this.lastState = state;
    this.link.send({ type: 'state', turn: this.turn, state });
  };

  private onConfirm = ({ id, message, from }: { id: string; message: string; from: TurnFrom }): void => {
    if (from !== 'watch' || this.turn === null) return;
    const whole = message.length <= MAX_TEXT;
    this.confirms.set(id, whole);
    this.link.send({ type: 'confirm', id, message: whole ? message : splitText(message, MAX_TEXT)[0]!, whole });
  };

  private onConfirmClosed = (id: string): void => {
    if (this.confirms.delete(id)) this.link.send({ type: 'closed', id });
  };

  private onNote = (text: string): void => {
    if (this.turn !== null) this.link.send({ type: 'note', turn: this.turn, text: splitText(text, MAX_TEXT)[0] ?? '' });
  };

  private onDone = (): void => {
    if (this.turn === null) return;
    this.queue = [];
    this.link.send({ type: 'done', turn: this.turn });
    this.turn = null;
  };

  private hangUp(why: string): void {
    logger.warn('watch', `Closed the connection: the watch sent ${why}`);
    this.link.close();
  }
}
