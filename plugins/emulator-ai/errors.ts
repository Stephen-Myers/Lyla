import { EmulatorAiError } from './client';
import { ERROR_CODES } from './endpoints';

/** Thrown when Lyla must ask the user before acting (for example several profiles match). */
export class ClarificationNeeded extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClarificationNeeded';
  }
}

export function friendlyError(error: unknown): string {
  if (error instanceof ClarificationNeeded) return error.message;
  if (error instanceof EmulatorAiError) {
    switch (error.code) {
      case ERROR_CODES.runConflict:
        return error.message.includes('already') ? error.message : 'Another run is already active in Emulator AI.';
      case ERROR_CODES.noActiveRun:
        return 'No Emulator AI run is active right now.';
      case ERROR_CODES.invalidRunState:
        return 'The run is not waiting for a step (step-through is off or it is mid-turn).';
      case ERROR_CODES.profileNotFound:
        return 'Emulator AI does not have that game profile.';
      case ERROR_CODES.serverBusy:
        return 'Emulator AI is busy; try again in a moment.';
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : String(error);
}

