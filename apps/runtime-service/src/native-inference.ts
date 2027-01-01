import { isAbsolute } from 'node:path';
import { isLocalExecutableFile, withPrivateTempDirectory } from '@hi-harness/fs';
import { ApplicationError, assertDataScope, type RequestContext } from '@hi-harness/contracts';
import type { CodexOptions } from '@hi-harness/harness-adapter/harness/codex';
import type { Harness, RunResult } from '@hi-harness/harness-adapter';
import type { ConfiguredRuntimeHost, VisualRequest, VisualResult } from '@hi-harness/runtime';
import { startCodexNativeTiming, createLogger } from '@hi-harness/observability';
import { captureHarnessPrompt, captureTokenUsage } from '@hi-harness/model-usage';
import { createCodexInferenceConnection } from './codex-inference.js';
import type { RuntimeHarnessOptions } from './harnesses-api.js';
type InferenceInput = Parameters<ConfiguredRuntimeHost['complete']>[2];
type Complete = RuntimeHarnessOptions['completeInference'];

export async function completeHarnessInference(
  harness: Harness,
  input: Parameters<Complete>[1],
  complete: Complete,
  failure = 'graph_native_inference_failed',
): Promise<string> {
  let result: RunResult;
  try {
    captureHarnessPrompt(input.prompt);
    result = await complete(harness, input, (usage) =>
      captureTokenUsage(usage, input.model, input.provider),
    );
  } finally {
    await harness.dispose();
  }
  if (result.failureReason === 'model_authorization_failed')
    throw new ApplicationError('unavailable', 'graph_model_access_denied');
  if (result.status !== 'completed' || !result.text)
    throw new ApplicationError('unavailable', failure);
  return result.text;
}
export function createNativeInference(
  options: CodexOptions,
  complete: Complete,
  entry?: () => Promise<Partial<CodexOptions>>,
) {
  const check = async () => {
    const native = { ...options, ...(await entry?.()) };
    if (
      native.command &&
      isAbsolute(native.command) &&
      !(await isLocalExecutableFile(native.command))
    )
      throw new ApplicationError('unavailable', 'graph_native_cli_missing');
    return native;
  };
  type Selection = import('@hi-harness/contracts').RuntimeModelSelection;
  async function withVisualSession<T>(
    model: Selection,
    use: (next: (input: VisualRequest) => VisualResult) => Promise<T>,
  ) {
    const native = await check();
    return withPrivateTempDirectory(async (cwd) => {
      const harness = createCodexInferenceConnection({
        ...native,
        cwd,
        disableMcpServers: true,
        config: { ...native.config, 'features.plugins': false, 'agents.enabled': false },
      });
      let sessionId: string | undefined;
      try {
        return await use(async (input) => {
          input.signal.throwIfAborted();
          const selection = {
            ...(model.provider && { provider: model.provider }),
            ...(model.reasoningEffort && { reasoningEffort: model.reasoningEffort }),
          };
          sessionId ??= (
            await harness.createConversation({
              model: { id: model.id, ...selection },
              toolNames: [],
            })
          ).id;
          let usage: import('@hi-harness/contracts').ModelTokenUsage | undefined;
          const result = await complete(
            harness,
            { ...input, model: model.id, ...selection },
            (value) => {
              usage = value;
            },
            sessionId,
          );
          input.signal.throwIfAborted();
          if (result.status !== 'completed' || !result.text)
            throw new ApplicationError('unavailable', 'visual_inference_failed');
          if (usage) captureTokenUsage(usage, model.id, model.provider);
          return { text: result.text, ...(usage && { usage }) };
        });
      } finally {
        await harness.dispose();
      }
    });
  }
  return {
    check: async () => {
      await check();
    },
    withVisualSession,
    visual(model: Selection, input: VisualRequest) {
      return withVisualSession(model, (next) => next(input));
    },
    async complete(context: RequestContext, input: InferenceInput) {
      const native = await check();
      if (!input.model) throw new ApplicationError('unavailable', 'graph_model_not_selected');
      const timing = await startCodexNativeTiming({
        ...context.scope,
        principalId: context.principalId,
      }).catch(() => {
        createLogger('runtime-native-timing').warn('receiver_unavailable');
        return undefined;
      });
      try {
        return await completeHarnessInference(
          createCodexInferenceConnection(
            timing
              ? { ...native, commandArgs: [...(native.commandArgs ?? []), ...timing.commandArgs] }
              : native,
          ),
          input,
          complete,
        );
      } finally {
        await timing?.close();
      }
    },
  };
}
/** Isolate local background inference from interactive sessions and user state. */
export function createLocalCodexInference(
  native: CodexOptions,
  prepareHome: (directory: string) => Promise<void>,
  complete: Complete,
  resolveCommand?: () => Promise<string | undefined>,
) {
  return (context: RequestContext, input: InferenceInput) => {
    assertDataScope(context.scope);
    input.signal.throwIfAborted();
    return withPrivateTempDirectory(async (home) => {
      const command = native.command ?? (await resolveCommand?.());
      await prepareHome(home);
      input.signal.throwIfAborted();
      return completeHarnessInference(
        createCodexInferenceConnection({
          ...native,
          ...(command ? { command } : {}),
          cwd: home,
          env: { ...(native.env ?? process.env), CODEX_HOME: home },
        }),
        input,
        complete,
      );
    });
  };
}
