import { DEFAULT_CONFIG } from '../config/defaults';

// Tests never call a real Ollama on this machine for embeddings.
DEFAULT_CONFIG.memory.embeddings = 'off';
