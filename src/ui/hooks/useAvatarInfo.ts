import { useEffect, useState } from 'react';
import type { AvatarInfo } from '@shared/avatar';

/** Orb or 3D character, and which model file; follows Settings and newly chosen files. */
export function useAvatarInfo(): AvatarInfo | null {
  const [info, setInfo] = useState<AvatarInfo | null>(null);
  useEffect(() => {
    const api = window.lyla;
    if (!api) return;
    void api.getAvatar().then(setInfo);
    return api.onAvatarChanged(setInfo);
  }, []);
  return info;
}
