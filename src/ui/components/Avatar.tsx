import { lazy, Suspense, useState } from 'react';
import type { AssistantState } from '@shared/types';
import type { AvatarInfo } from '@shared/avatar';
import { HoloAvatar } from './HoloAvatar';

// Loaded on first use, so the orb never pulls in three.js.
const VrmAvatar = lazy(() => import('./VrmAvatar'));

export function showsCharacter(info: AvatarInfo | null): boolean {
  return info?.mode === 'vrm' && info.modelStamp !== null;
}

/** The 3D character when one is chosen and loads; the orb otherwise. */
export function Avatar({
  state,
  info,
  width,
  height,
}: {
  state: AssistantState;
  info: AvatarInfo | null;
  width: number;
  height: number;
}) {
  // Keyed by file, so choosing a new model clears an old model's error.
  const [failed, setFailed] = useState<{ stamp: number | null; message: string } | null>(null);
  const stamp = info?.modelStamp ?? null;
  const error = failed && failed.stamp === stamp ? failed.message : null;

  if (!showsCharacter(info) || error) {
    return (
      <div title={error ? `Couldn't load the 3D model: ${error}` : undefined}>
        <HoloAvatar state={state} />
      </div>
    );
  }
  return (
    <Suspense fallback={<HoloAvatar state={state} />}>
      <VrmAvatar
        key={stamp}
        state={state}
        offsetY={info?.offsetY ?? 0}
        width={width}
        height={height}
        onError={(message) => {
          console.error('[avatar]', message);
          setFailed({ stamp, message });
        }}
      />
    </Suspense>
  );
}
