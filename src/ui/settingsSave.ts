import type { CompanionConfig } from '@shared/types';

/** Every companion setting except the position: the main process keeps the latest one from dragging. */
export function companionToSave(companion: CompanionConfig): Omit<CompanionConfig, 'overlayPosition'> {
  const { overlayPosition: _dragged, ...rest } = companion;
  return rest;
}
