import { useEffect, useRef, useState } from 'react';
import type { AssistantState, ChatMessage } from '@shared/types';
import { Avatar, showsCharacter } from './components/Avatar';
import { useAvatarInfo } from './hooks/useAvatarInfo';
import { bubbleMessage } from './overlayBubble';

const BUBBLE_MS = 8000;
const FADE_MS = 400;
const DRAG_THRESHOLD_PX = 4;
/** Moving from the orb to the input crosses empty space; keep the input up meanwhile. */
const HOVER_LINGER_MS = 600;

/** The always-on-top companion: orb, speech bubble, and a quick input. */
export function Overlay() {
  const [state, setState] = useState<AssistantState>('idle');
  const [handsFree, setHandsFree] = useState(false);
  const [bubble, setBubble] = useState<ChatMessage | null>(null);
  const [fading, setFading] = useState(false);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState('');
  // Messages already in the chat when the overlay opened are never shown.
  const ignore = useRef<Set<string> | null>(null);
  const expired = useRef(new Set<string>());
  const drag = useRef<{ x: number; y: number; moved: number } | null>(null);
  const avatarInfo = useAvatarInfo();

  useEffect(() => {
    const api = window.lyla;
    if (!api) return;
    const onMessages = (messages: ChatMessage[]) => {
      if (!ignore.current) {
        ignore.current = new Set(messages.map((m) => m.id));
        return;
      }
      const next = bubbleMessage(messages, ignore.current);
      setBubble(next && !expired.current.has(next.id) ? next : null);
    };
    void api.getSnapshot().then((s) => {
      if (s) setState(s.state);
      setHandsFree(Boolean(s?.handsFree));
      onMessages(s?.messages ?? []);
    });
    const unsubs = [
      api.onSnapshot((s) => {
        setState(s.state);
        setHandsFree(Boolean(s.handsFree));
        onMessages(s.messages);
      }),
      api.onState(setState),
    ];
    return () => unsubs.forEach((u) => u());
  }, []);

  // Clicks pass through the window except over elements marked data-hit.
  useEffect(() => {
    const api = window.lyla;
    if (!api) return;
    let interactive = false;
    let linger: ReturnType<typeof setTimeout> | undefined;
    const set = (on: boolean) => {
      if (drag.current) return;
      if (on !== interactive) {
        interactive = on;
        api.overlayInteractive(on);
      }
      clearTimeout(linger);
      if (on) setHover(true);
      else linger = setTimeout(() => setHover(false), HOVER_LINGER_MS);
    };
    const move = (e: MouseEvent) => set(Boolean((e.target as Element | null)?.closest?.('[data-hit]')));
    const leave = () => set(false);
    document.addEventListener('mousemove', move);
    document.documentElement.addEventListener('mouseleave', leave);
    return () => {
      clearTimeout(linger);
      document.removeEventListener('mousemove', move);
      document.documentElement.removeEventListener('mouseleave', leave);
    };
  }, []);

  const bubbleId = bubble?.id;
  const bubbleDone = bubble?.status === 'complete';
  const pinned = hover || focused;
  useEffect(() => {
    setFading(false);
    if (!bubbleId || !bubbleDone || pinned) return;
    const fade = setTimeout(() => setFading(true), BUBBLE_MS);
    const gone = setTimeout(() => {
      expired.current.add(bubbleId);
      setBubble((b) => (b?.id === bubbleId ? null : b));
    }, BUBBLE_MS + FADE_MS);
    return () => {
      clearTimeout(fade);
      clearTimeout(gone);
    };
  }, [bubbleId, bubbleDone, pinned]);

  return (
    <div className="overlay-root">
      {bubble && (
        <div
          className={`overlay-bubble${fading ? ' fading' : ''}`}
          data-hit
          title="Open LYLA"
          onClick={() => window.lyla?.showMain()}
        >
          <span className="overlay-bubble-text">{bubble.content.trim()}</span>
        </div>
      )}
      {(hover || focused || text) && (
        <textarea
          className="overlay-input"
          data-hit
          rows={1}
          value={text}
          placeholder="Talk to LYLA…"
          aria-label="Message LYLA"
          onChange={(e) => setText(e.target.value)}
          onPointerDown={(e) => {
            const input = e.currentTarget;
            window.lyla?.overlayTyping(true);
            // The click landed before the window could take focus; focus once it can.
            setTimeout(() => input.focus(), 50);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            window.lyla?.overlayTyping(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (text.trim()) void window.lyla?.sendMessage(text.trim());
              setText('');
            } else if (e.key === 'Escape') {
              setText('');
              e.currentTarget.blur();
            }
          }}
        />
      )}
      <div
        className={`overlay-orb${showsCharacter(avatarInfo) ? ' character' : ''}${handsFree ? ' hands-free' : ''}`}
        style={showsCharacter(avatarInfo) ? { width: avatarInfo!.width, height: avatarInfo!.height } : undefined}
        data-hit
        title="Drag to move · click to talk"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.screenX, y: e.screenY, moved: 0 };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.screenX - d.x;
          const dy = e.screenY - d.y;
          if (!dx && !dy) return;
          d.x = e.screenX;
          d.y = e.screenY;
          d.moved += Math.abs(dx) + Math.abs(dy);
          window.lyla?.overlayDrag(dx, dy);
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          if (!d) return;
          if (d.moved < DRAG_THRESHOLD_PX) window.lyla?.talkPress();
          else window.lyla?.overlayDragEnd();
        }}
        // Capture can be lost without a pointerup; a stuck drag would keep the window catching clicks.
        onLostPointerCapture={() => {
          const d = drag.current;
          drag.current = null;
          if (d && d.moved >= DRAG_THRESHOLD_PX) window.lyla?.overlayDragEnd();
        }}
      >
        <Avatar state={state} info={avatarInfo} width={avatarInfo?.width ?? 180} height={avatarInfo?.height ?? 260} />
      </div>
    </div>
  );
}
