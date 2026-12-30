import {
  ApplicationError,
  type RuntimeModelProtocol,
  type RuntimeModelSelection,
  type ModelTokenUsage,
} from '@hi-harness/contracts';
import { captureTokenUsage, parseModelUsage } from '@hi-harness/model-usage';
import type { VisualRequest, VisualResult } from './api.js';

export function visualBody(
  protocol: RuntimeModelProtocol,
  model: string,
  { prompt, image }: VisualRequest,
  limit = 2048,
) {
  const max = Math.min(limit, 2048);
  return protocol === 'responses'
    ? {
        model,
        store: false,
        stream: true,
        max_output_tokens: max,
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_text', text: prompt },
              ...(image ? [{ type: 'input_image', image_url: image }] : []),
            ],
          },
        ],
      }
    : {
        model,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: max,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              ...(image ? [{ type: 'image_url', image_url: { url: image } }] : []),
            ],
          },
        ],
      };
}
function invalid(): never {
  throw new ApplicationError('unavailable', 'model_invalid_response');
}
function object(value: unknown) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

// An interrupted stream must never turn a partial model answer into an input.
async function* records(response: Response, signal: AbortSignal) {
  if (!response.body) invalid();
  const events = response.headers.get('content-type')?.includes('text/event-stream');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '',
    size = 0;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      size += value?.byteLength ?? 0;
      if (size > 2 * 1024 * 1024) invalid();
      pending += decoder.decode(value, { stream: !done });
      if (events) {
        const frames = pending.split(/\r?\n\r?\n/);
        pending = done ? '' : frames.pop()!;
        for (const frame of frames) {
          const data = frame
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (data === '[DONE]') return;
          if (data) yield object(JSON.parse(data));
        }
      }
      if (done) break;
    }
    if (!events) yield object(JSON.parse(pending));
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readVisualResponse(
  response: Response,
  protocol: RuntimeModelProtocol,
  model: RuntimeModelSelection,
  input: VisualRequest,
): VisualResult {
  if (!response.ok) {
    await response.body?.cancel();
    throw new ApplicationError('unavailable', 'model_http_error');
  }
  let text = '',
    complete = false,
    usage: ModelTokenUsage | undefined;
  const append = (part: unknown) => {
    if (typeof part !== 'string' || complete || text.length + part.length > 16384) invalid();
    text += part;
    if (part) input.onDelta?.(part);
  };
  for await (const event of records(response, input.signal)) {
    if (event.error || event.type === 'error') invalid();
    if (protocol === 'responses') {
      if (event.type === 'response.output_text.delta') {
        append(event.delta);
        continue;
      }
      if (
        event.type === 'response.incomplete' ||
        event.type === 'response.failed' ||
        event.type === 'response.refusal.delta'
      )
        invalid();
      if (event.type && event.type !== 'response.completed') continue;
      const result = event.type ? object(event.response) : event;
      if (complete || result.status !== 'completed' || !Array.isArray(result.output)) invalid();
      let final = '';
      for (const item of result.output.map(object)) {
        if (item.type === 'reasoning') continue;
        if (item.type !== 'message' || !Array.isArray(item.content)) invalid();
        for (const part of item.content.map(object)) {
          if (part.type !== 'output_text' || typeof part.text !== 'string') invalid();
          final += part.text;
        }
      }
      if (!text) append(final);
      if (text !== final) invalid();
      complete = true;
      usage = parseModelUsage('responses', result);
    } else {
      usage = parseModelUsage('openai', event) ?? usage;
      if (!Array.isArray(event.choices) || event.choices.length > 1) invalid();
      if (!event.choices.length) continue;
      const choice = object(event.choices[0]);
      if (complete || (choice.index !== undefined && choice.index !== 0)) invalid();
      const message = object(choice.delta ?? choice.message);
      if (message.tool_calls || message.function_call || message.refusal) invalid();
      if (message.content != null) append(message.content);
      if (choice.finish_reason != null) {
        if (choice.finish_reason !== 'stop') invalid();
        complete = true;
      }
    }
  }
  input.signal.throwIfAborted();
  if (!complete || !text.trim()) invalid();
  if (usage) captureTokenUsage(usage, model.id, model.provider);
  return { text, ...(usage && { usage }) };
}
