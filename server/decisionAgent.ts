import { DecisionEngine, type ProcessFrameOutcome } from '../shared/decisionEngine.js';
import { DisasterStorage } from './storage.js';

export type { ProcessFrameOutcome };

/**
 * Server-side DecisionAgent backed by Node 24's SQLite DisasterStorage.
 */
export class DecisionAgent extends DecisionEngine {
  constructor(room: string, silentTimeoutMs = 15_000, storage?: DisasterStorage) {
    super(room, silentTimeoutMs, storage ?? new DisasterStorage(':memory:'));
  }
}
