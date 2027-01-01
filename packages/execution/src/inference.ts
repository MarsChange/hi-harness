import {
  ExecutionEventGapError,
  type Harness,
  type RunResult,
  type TokenUsage,
} from '@hi-harness/harness-adapter';

/** The host can supply its own private tool-free session for consecutive turns. */
export async function runHarnessInference(
  sdk: Harness,
  input: {
    prompt: string;
    signal: AbortSignal;
    model?: string;
    provider?: string;
    reasoningEffort?: string;
    image?: string;
    onDelta?(text: string): void;
  },
  onUsage: (usage: TokenUsage) => void,
  sessionId?: string,
): Promise<RunResult> {
  input.signal.throwIfAborted();
  const image = input.image?.match(/^data:(image\/(?:png|jpeg));base64,([a-zA-Z0-9+/]+={0,2})$/);
  if (
    input.image !== undefined &&
    (!image || input.image.length > 4194304 || (await sdk.describe()).name !== 'codex')
  )
    throw Error('image_input_unsupported');
  const id =
    sessionId ??
    (
      await sdk.createConversation({
        ...(input.model
          ? {
              model: {
                id: input.model,
                ...(input.provider ? { provider: input.provider } : {}),
                ...(input.reasoningEffort && { reasoningEffort: input.reasoningEffort }),
              },
            }
          : {}),
        toolNames: [],
      })
    ).id;
  const run = await sdk.startRun(id, input.prompt, {
    signal: input.signal,
    ...(image && {
      inputBlocks: [
        { type: 'text' as const, text: input.prompt },
        { type: 'image' as const, mimeType: image[1]!, data: image[2]! },
      ],
    }),
    authorizeTool: async () => 'deny',
    userInputDeniedReason: 'Independent inference does not accept user input',
  });
  try {
    for await (const event of run.events()) {
      if (event.type === 'usage.updated') onUsage(event.usage);
      if (event.type === 'text.delta' && !input.signal.aborted) input.onDelta?.(event.text);
    }
  } catch (error) {
    if (!(error instanceof ExecutionEventGapError)) throw error;
    console.warn('Inference usage observation incomplete: execution event gap');
  }
  return await run.result;
}
