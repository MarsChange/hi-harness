import type { VisualInference } from '@hi-harness/plugin-sdk';
import type { ChatMessage, LiveModel, Usage } from './types.js';

// Flatten the trusted instructions and JSON evidence into a single isolated
// inference, with an optional separate image part for visual turns.
function request(messages: ChatMessage[]) {
  const text: string[] = [];
  let image: string | undefined;
  for (const message of messages) {
    if (typeof message.content === 'string') text.push(message.content);
    else
      for (const part of message.content) {
        if (part.type === 'text') text.push(part.text);
        else if (!image) image = part.image_url.url;
        else throw Error('multiple_images');
      }
  }
  return { prompt: text.join('\n\n'), ...(image && { image }) };
}

export class RuntimeLiveModel implements LiveModel {
  lastUsage?: Usage;
  constructor(private readonly host: VisualInference) {}
  async #complete(messages: ChatMessage[], signal: AbortSignal, onDelta?: (text: string) => void) {
    const start = Date.now();
    delete this.lastUsage;
    signal.throwIfAborted();
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    let result;
    try {
      // Stop locally even if a provider is slow to acknowledge cancellation.
      result = await Promise.race([
        this.host.complete({
          ...request(messages),
          signal,
          ...(onDelta && { onDelta }),
        }),
        cancelled,
      ]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
    signal.throwIfAborted();
    if (result.usage) {
      const { inputTokens, outputTokens, cachedInputTokens } = result.usage;
      this.lastUsage = {
        promptTokens: inputTokens,
        completionTokens: outputTokens,
        ...(cachedInputTokens !== undefined && { cachedTokens: cachedInputTokens }),
      };
    }
    return {
      content: result.text,
      elapsedMs: Date.now() - start,
      ...(this.lastUsage && { usage: this.lastUsage }),
    };
  }
  async *streamFast(messages: ChatMessage[], signal: AbortSignal) {
    const release = new AbortController();
    const child = AbortSignal.any([signal, release.signal]);
    let wake: (() => void) | undefined;
    let pending = '',
      seen = '',
      ended = false;
    const completion = this.#complete(messages, child, (part) => {
      if (child.aborted) return;
      if (seen.length + part.length > 16384) throw Error('invalid_command');
      pending += part;
      seen += part;
      wake?.();
    });
    const finish = () => {
      ended = true;
      wake?.();
    };
    completion.then(finish, finish);
    try {
      while (!ended || pending) {
        child.throwIfAborted();
        if (!pending)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        const delta = pending;
        pending = '';
        if (delta) yield delta;
      }
      const { content } = await completion;
      // Native providers can return the final answer without streaming deltas.
      if (!seen) yield content;
      else if (content !== seen) throw Error('stream_mismatch');
    } finally {
      release.abort();
    }
  }
  completeSlow(messages: ChatMessage[], signal: AbortSignal) {
    return this.#complete(messages, signal);
  }
}
