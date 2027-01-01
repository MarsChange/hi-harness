import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import type { VisualInference } from '@hi-harness/plugin-sdk';
import type { LiveRequest, LiveModel, Usage } from './types.js';

const metrics = channel('hi-skydive.inference');

export class RuntimeLiveModel implements LiveModel {
  readonly taskId = randomUUID();
  lastUsage?: Usage;
  #turn = 0;
  #started = false;
  constructor(
    private readonly host: VisualInference,
    private readonly next?: VisualInference['complete'],
  ) {}
  get continuous() {
    return !!this.next;
  }
  async #complete(request: LiveRequest, signal: AbortSignal, onDelta?: (text: string) => void) {
    const start = Date.now();
    const { prompt, image, mode, axChange } = request;
    const next = onDelta && this.next;
    const session = next ? (this.#started ? 'continue' : 'start') : 'isolated';
    if (next) this.#started = true;
    const turn = ++this.#turn;
    let firstTextMs: number | undefined;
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
        (next ?? this.host.complete.bind(this.host))({
          prompt,
          ...(image && { image }),
          signal,
          ...(onDelta && {
            onDelta(text: string) {
              if (text) firstTextMs ??= Date.now() - start;
              onDelta(text);
            },
          }),
        }),
        cancelled,
      ]);
    } finally {
      signal.removeEventListener('abort', abort);
      // Only counters leave the task. Never log the prompt, image or command.
      if (metrics.hasSubscribers) {
        const usage = result?.usage;
        metrics.publish({
          taskId: this.taskId,
          turn,
          mode,
          session,
          axChange,
          elapsedMs: Date.now() - start,
          firstTextMs,
          promptBytes: Buffer.byteLength(prompt),
          imageBytes: image ? Buffer.byteLength(image.slice(image.indexOf(',') + 1), 'base64') : 0,
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
          cachedInputTokens: usage?.cachedInputTokens,
          reasoningOutputTokens: usage?.reasoningOutputTokens,
        });
      }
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
  async *streamFast(request: LiveRequest, signal: AbortSignal) {
    const release = new AbortController();
    const child = AbortSignal.any([signal, release.signal]);
    let wake: (() => void) | undefined;
    let pending = '',
      seen = '',
      ended = false;
    const completion = this.#complete(request, child, (part) => {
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
  completeSlow(request: LiveRequest, signal: AbortSignal) {
    return this.#complete(request, signal);
  }
}
