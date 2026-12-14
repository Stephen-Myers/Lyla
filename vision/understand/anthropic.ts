import type { LlmConfig } from '../../shared/types';
import { DEFAULT_MODELS } from '../../config/llmDefaults';
import { ANTHROPIC_MIN_MAX_TOKENS, anthropicRequestBase } from '../../ai/llm/anthropic';
import { buildVisionUserPrompt, readingFromModelText } from '../context';
import { linkSignals, readErrorBody } from './http';
import type { VisionAnalysisRequest, VisionProvider, VisionReadingResult } from './provider';

export class AnthropicVisionProvider implements VisionProvider {
  readonly id = 'anthropic';
  readonly model: string;
  private readonly apiKey: string;

  constructor(config: LlmConfig) {
    this.model = config.model || DEFAULT_MODELS.anthropic;
    this.apiKey = config.apiKey;
  }

  async analyze(request: VisionAnalysisRequest): Promise<VisionReadingResult> {
    if (!this.apiKey.trim()) {
      throw new Error('Anthropic vision needs an API key in Settings.');
    }
    const base = anthropicRequestBase(this.apiKey, this.model);
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: base.headers,
      body: JSON.stringify({
        ...base.body,
        max_tokens: ANTHROPIC_MIN_MAX_TOKENS,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: request.image.mimeType,
                  data: request.image.bytes.toString('base64'),
                },
              },
              {
                type: 'text',
                text: buildVisionUserPrompt({
                  question: request.question,
                  application: request.hint?.application,
                  windowTitle: request.hint?.windowTitle,
                  displayLabel: request.hint?.displayLabel,
                }),
              },
            ],
          },
        ],
      }),
      signal: linkSignals(request.signal, 45_000),
    });
    if (!response.ok) {
      throw new Error(`Anthropic vision error ${response.status}: ${await readErrorBody(response)}`);
    }
    const json = (await response.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text =
      json.content?.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n') ?? '';
    return {
      reading: readingFromModelText(text),
      source: 'model',
      providerId: this.id,
      model: this.model,
      ...(json.usage ? { usage: { inputTokens: json.usage.input_tokens ?? 0, outputTokens: json.usage.output_tokens ?? 0 } } : {}),
    };
  }
}
