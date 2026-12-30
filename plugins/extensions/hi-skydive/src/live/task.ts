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
  const frames = new CuaFrameSource(
    async (input, attach) => {
      failure = undefined;
      const result = await call(input, attach);
      const { stage, reason } = object(result);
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
  const model = new RuntimeLiveModel(inference);
  const result = await new LiveLoop({ model, frames, executor, signal }).submitTask(goal);
  return { ...result, ...failure };
}
