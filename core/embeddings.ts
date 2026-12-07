import { logger } from './logging';

/** Turns text into vectors for similarity search. Returns null when it cannot. */
export interface Embedder {
  /** Stored with each vector, so vectors from another model are never compared. */
  readonly model: string;
  embed(texts: string[]): Promise<Float32Array[] | null>;
}

/** How long to wait before trying again after Ollama was unreachable. */
const RETRY_AFTER_MS = 10 * 60_000;

/**
 * Embeddings from a local Ollama model (nomic-embed-text by default), so
 * memories never leave the machine. When Ollama is not running or the model
 * is not pulled, it returns null and memory falls back to keyword search.
 */
export class OllamaEmbedder implements Embedder {
  private unavailableUntil = 0;
  private warned = false;

  constructor(
    readonly model: string,
    private baseUrl: string,
  ) {}

  get available(): boolean {
    return Date.now() >= this.unavailableUntil;
  }

  async embed(texts: string[]): Promise<Float32Array[] | null> {
    if (!texts.length) return [];
    if (!this.available) return null;
    try {
      const response = await fetch(`${this.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: this.model, input: texts }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`Ollama ${response.status}: ${(await response.text()).slice(0, 200)}`);
      const json = (await response.json()) as { embeddings?: number[][] };
      if (!json.embeddings || json.embeddings.length !== texts.length) throw new Error('Ollama returned no embeddings');
      this.warned = false;
      return json.embeddings.map((v) => normalize(Float32Array.from(v)));
    } catch (error) {
      this.unavailableUntil = Date.now() + RETRY_AFTER_MS;
      if (!this.warned) {
        logger.warn('memory', `Local embeddings unavailable (${this.model}); using keyword search`, error);
        this.warned = true;
      }
      return null;
    }
  }
}

function normalize(v: Float32Array): Float32Array {
  let sum = 0;
  for (const x of v) sum += x * x;
  const length = Math.sqrt(sum) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= length;
  return v;
}

/** Cosine similarity of two normalized vectors. */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

export function toBlob(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
}

export function fromBlob(blob: Uint8Array): Float32Array {
  // Copy: the blob's buffer may not be 4-byte aligned.
  const copy = new Uint8Array(blob);
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
}
