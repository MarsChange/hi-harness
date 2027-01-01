import type { JsonValue, VisualInference } from '@hi-harness/plugin-sdk';
import { CuaFrameSource, type WindowCall, type WindowCrop } from './frames.js';
import { CuaExecutor } from './executor.js';
import { LiveLoop } from './loop.js';
import { RuntimeLiveModel } from './model.js';
import { object } from '../stdio.js';

export async function runWindowTask(
  goal: string,
  initial: JsonValue,
  inference: VisualInference,
  signal: AbortSignal,
  call: WindowCall,
  cancelRead: () => void,
  crop: WindowCrop,
) {
  // Observation and dispatch both pass through this boundary. Preserve only
  // the final failed operation's diagnostic codes, never its window evidence.
  let failure: { stage: string; cause?: string } | undefined;
  let lastClick: JsonValue | undefined;
  const frames = new CuaFrameSource(
    async (input, attach) => {
      failure = undefined;
      const result = await call(input, attach);
      const { stage, reason, click } = object(result);
      if (click) lastClick = click as JsonValue;
      if (typeof stage === 'string') {
        failure = { stage, ...(typeof reason === 'string' && { cause: reason }) };
      }
      return result;
    },
    initial,
    signal,
    cancelRead,
    crop,
  );
  const executor = new CuaExecutor(frames);
  const run = (next?: VisualInference['complete']) => {
    const model = new RuntimeLiveModel(inference, next);
    return new LiveLoop({ model, frames, executor, signal }).submitTask(goal);
  };
  const result = inference.withSession ? await inference.withSession(run) : await run();
  return { ...result, ...failure, ...(lastClick && { lastClick }) };
}
