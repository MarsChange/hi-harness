import { AsyncLocalStorage } from 'node:async_hooks';
import {
  ApplicationError,
  dataScopeKey,
  type RequestContext,
  type ToolInvocation,
  type ToolOrigin,
} from '@hi-harness/contracts';
import type { VisualInference } from '@hi-harness/plugin-sdk';
import type {
  RuntimeBinding,
  RuntimeProfileConfiguration,
  RuntimeModelRegistry,
  RuntimeModelTarget,
} from './api.js';

// The capability follows this one asynchronous dispatch. It cannot be serialized
// in a tool argument, copied to the Gateway, or retained by a later tool.
export function visualScope(registry: RuntimeModelRegistry | undefined) {
  const current = new AsyncLocalStorage<{
    owner: RequestContext;
    runId: string;
    callId: string;
    name: string;
    inference: VisualInference;
  }>();
  return {
    resolve(context: RequestContext, call: ToolInvocation) {
      const active = current.getStore();
      if (
        !active ||
        active.inference.signal.aborted ||
        context.delegationRef ||
        active.owner.principalId !== context.principalId ||
        dataScopeKey(active.owner.scope) !== dataScopeKey(context.scope) ||
        active.runId !== call.runId ||
        active.callId !== call.callId ||
        active.name !== call.name
      )
        return;
      return active.inference;
    },
    async invoke<T>(
      owner: RequestContext,
      call: ToolInvocation,
      origin: ToolOrigin | null,
      binding: RuntimeBinding,
      profile: RuntimeProfileConfiguration,
      target: RuntimeModelTarget,
      invoke: () => Promise<T>,
    ) {
      if (
        owner.delegationRef ||
        origin?.trigger?.kind !== 'human' ||
        origin.freshBackground ||
        origin.backgroundTask
      )
        return invoke();
      const run = binding.visualRun?.(origin.runId);
      if (!run || run.signal.aborted) return invoke();
      const { model } = run;
      const managed = model.configurationId || model.accountProviderId;
      if (managed ? !registry?.visual : !profile.nativeInference?.visual || profile.inference)
        return invoke();
      const release = new AbortController();
      const signal = AbortSignal.any([run.signal, release.signal]);
      let busy = false;
      const nativeSession = !managed && profile.nativeInference?.withVisualSession;
      let sessionOpen = false;
      type Complete = VisualInference['complete'];
      const guarded =
        (send: Complete, lifetime: AbortSignal): Complete =>
        async ({ prompt, image, signal: request, onDelta }) => {
          lifetime.throwIfAborted();
          if (
            busy ||
            typeof prompt !== 'string' ||
            !prompt.trim() ||
            (image !== undefined &&
              (typeof image !== 'string' ||
                image.length > 4194304 ||
                !/^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)[a-zA-Z0-9+/]+={0,2}$/.test(
                  image,
                )))
          )
            throw new ApplicationError('invalid_request', 'Invalid visual inference request');
          const child = AbortSignal.any([lifetime, request, AbortSignal.timeout(60000)]);
          child.throwIfAborted();
          busy = true;
          try {
            const input = {
              prompt,
              ...(image && { image }),
              signal: child,
              ...(onDelta && {
                onDelta: (text: string) => {
                  child.throwIfAborted();
                  onDelta(text);
                },
              }),
            };
            const result = await send(input);
            child.throwIfAborted();
            if (!result.text.trim() || result.text.length > 16384)
              throw new ApplicationError('unavailable', 'Invalid visual inference output');
            return result;
          } finally {
            busy = false;
          }
        };
      const inference: VisualInference = {
        ...(run.requestText && { requestText: run.requestText }),
        signal,
        complete: guarded(
          (input) =>
            managed
              ? registry!.visual!(owner, target, model, input)
              : profile.nativeInference!.visual!(model, input),
          signal,
        ),
        ...(nativeSession && {
          async withSession<T>(use: (next: Complete) => Promise<T>) {
            signal.throwIfAborted();
            if (sessionOpen || busy)
              throw new ApplicationError('invalid_request', 'Visual session busy');
            sessionOpen = true;
            const scope = new AbortController();
            const lifetime = AbortSignal.any([signal, scope.signal]);
            try {
              return await nativeSession(model, async (next) => {
                try {
                  lifetime.throwIfAborted();
                  return await use(guarded(next, lifetime));
                } finally {
                  scope.abort();
                }
              });
            } finally {
              sessionOpen = false;
            }
          },
        }),
      };
      try {
        return await current.run(
          { owner, callId: call.callId, name: call.name, runId: origin.runId, inference },
          invoke,
        );
      } finally {
        release.abort();
      }
    },
  };
}
