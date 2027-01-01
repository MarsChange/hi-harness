// Adapted from Linger-Skydive 5486518c, Copyright (c) 2026 SimplexAI Labs. MIT, see LICENSE.linger.
/*!
MIT License

Copyright (c) 2026 SimplexAI Labs

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import { setTimeout as delay } from 'node:timers/promises';
import { SignatureWindow, commandSignature } from './cycle.js';
import { LiveGrammarParser } from './grammar.js';
import { LiveLedger } from './ledger.js';
import { ground, ObservationRoute } from './grounding.js';
import { axPrompt, cropPrompt, fastPrompt, slowPrompt } from './prompts.js';
import { object } from '../stdio.js';

import { LiveFailure } from './types.js';
import type {
  LiveActionResult,
  LiveFrame,
  LiveExecutor,
  LiveFrameSource,
  LiveModel,
  LiveTaskStatus,
  LiveSlowDecision,
} from './types.js';
const STALE_CONTEXT_ERROR_RE = /\b(?:stale_context|stale_display_frame|no_frame_mapping)\b/i;

const PREMATURE_PROGRESS_DONE_RE =
  /(?:^|[.;:!?\n]\s*|\b(?:but|and|while|though|although|however)\s+)(?:the\s+)?(?:game|task|stage|level|round|process|work|it)\s+is\s+(?:still\s+)?(?:in\s+progress|not\s+(?:yet\s+)?(?:finished|completed|done))\b|\bstarted\s+the\s+game\b|\binitial\s+\w+\s+actions?\b|\bstill\s+not\s+(?:finished|completed|done)\b|仍在(?:进行|运行)中|尚未完成|刚开始/i;

/**
 * Returns `true` when a `done` summary explicitly admits the task is still in
 * progress or only started, so Slow-gear verification must reject premature exit.
 */
export function isPrematureProgressDoneSummary(summary: string | undefined): boolean {
  if (!summary) return false;
  return PREMATURE_PROGRESS_DONE_RE.test(summary);
}
function isStaleContextError(error: string | undefined): boolean {
  return Boolean(error && STALE_CONTEXT_ERROR_RE.test(error));
}

function reflect(text: string): LiveSlowDecision {
  const { goal_met, keep_running, next_plan, user_reply } = object(JSON.parse(text));
  if (
    typeof goal_met !== 'boolean' ||
    typeof keep_running !== 'boolean' ||
    (goal_met && keep_running) ||
    typeof next_plan !== 'string' ||
    (keep_running && !next_plan.trim()) ||
    (user_reply !== undefined && typeof user_reply !== 'string')
  )
    throw new LiveFailure('invalid_review');
  return {
    taskCompleted: goal_met,
    shouldContinue: keep_running,
    nextActionPlan: next_plan,
    ...(user_reply && { userReply: user_reply.slice(0, 1024) }),
  };
}

interface LiveLoopOptions {
  readonly model: LiveModel;
  readonly executor: LiveExecutor;
  readonly frames: LiveFrameSource;
  readonly signal: AbortSignal;
}

// Text-only window track of LiveLoop (§9). The CUA writer already owns OS
// settling and validation, so a second capture is needed only on a missing
// or stale observation. No speculative actions or local shell are available.
export class LiveLoop {
  #closed = false;
  constructor(private readonly options: LiveLoopOptions) {}

  async #refresh(after: number, previous: number) {
    const fresh = await this.options.frames.waitFresh(after, 12000);
    if (!fresh.fresh || !fresh.frame || fresh.frame.seq <= previous)
      throw new LiveFailure('no_fresh_frame');
    return fresh.frame;
  }
  async #postFrame(lastGui: LiveActionResult, preStepLatestSeq: number) {
    const latestBeforeWait = this.options.frames.latest();
    const companionAlreadyDeliveredFreshFrame =
      lastGui.ok &&
      latestBeforeWait !== undefined &&
      latestBeforeWait.seq > preStepLatestSeq &&
      (lastGui.settledFrameSeq !== undefined && lastGui.settledFrameSeq > 0
        ? latestBeforeWait.companionSeq >= lastGui.settledFrameSeq
        : latestBeforeWait.ts >= lastGui.finishedAt);
    if (companionAlreadyDeliveredFreshFrame) return latestBeforeWait;
    return this.#refresh(lastGui.finishedAt, preStepLatestSeq);
  }

  async submitTask(text: string, source: 'text' = 'text') {
    if (this.#closed || source !== 'text' || !text.trim() || text.length > 4096)
      throw new LiveFailure('invalid_task');
    this.#closed = true;
    const { executor, model, frames, signal } = this.options;
    const taskId = model.taskId,
      start = Date.now();
    const ledger = new LiveLedger(text.trim(), model.continuous);
    let route = new ObservationRoute(text);
    const cycleWindow = new SignatureWindow();
    const decisions = { ax: 0, vision: 0, crop: 0, slow: 0, recoveries: 0 };
    let requireVision = false,
      waits = 0,
      consecutiveMisses = 0;
    let burst = 0,
      steps = 0,
      actions = 0,
      consecutiveStaleContextSteps = 0;
    let lastDispatch: LiveActionResult['dispatch'];
    let tokens = 0,
      measured = 0,
      calls = 0;
    const account = () => {
      calls++;
      if (model.lastUsage) {
        tokens += model.lastUsage.promptTokens + model.lastUsage.completionTokens;
        measured++;
      }
    };
    const end = (status: LiveTaskStatus, reason?: string, summary?: string) => ({
      type: 'task.completed',
      taskId,
      status,
      steps,
      actions,
      totalMs: Date.now() - start,
      decisions,
      ...(reason && { reason }),
      ...(summary && { summary: summary.slice(0, 1024) }),
      ...(lastDispatch && { lastDispatch }),
      ...(measured && { usage: { tokens, measured, calls } }),
    });
    let stage = 'capture_failed';
    try {
      signal.throwIfAborted();
      executor.beginTask();
      let currentFrame: LiveFrame | undefined = await frames.capture();
      if (!currentFrame) throw new LiveFailure('no_frame');
      const maxSteps = 36,
        maxBurst = 12;
      while (steps < maxSteps) {
        signal.throwIfAborted();
        if (currentFrame.secureInput) throw new LiveFailure('secure_input');
        const axOnly =
          currentFrame.ax?.menu === true ||
          (!requireVision &&
            !!currentFrame.ax &&
            Date.now() - currentFrame.ts <= 5000 &&
            route.preferAX(currentFrame));
        if (!axOnly && !currentFrame.jpeg) {
          stage = 'no_fresh_frame';
          currentFrame = await frames.withVision(currentFrame);
        }
        const preStepLatestSeq = currentFrame.seq;
        steps++;
        burst++;
        stage = 'model_failed';
        const parser = new LiveGrammarParser();
        const commands = [];
        requireVision = false;
        const mode = axOnly ? 'ax' : 'vision';
        decisions[mode]++;
        const messages = ledger.request(currentFrame, axOnly ? axPrompt : fastPrompt, mode);
        for await (const delta of model.streamFast(messages, signal)) {
          signal.throwIfAborted();
          stage = 'invalid_command';
          commands.push(...parser.feed(delta));
          stage = 'model_failed';
        }
        account();
        signal.throwIfAborted();
        stage = 'invalid_command';
        commands.push(...parser.flush());
        if (commands.length !== 1) throw new LiveFailure('invalid_command');
        stage = 'grounding_failed';
        const proposed = commands[0]!;
        const grounded = await ground(
          proposed,
          currentFrame,
          axOnly,
          frames,
          async (crop, target) => {
            decisions.crop++;
            const answer = await model.completeSlow(
              ledger.request(crop, cropPrompt, 'crop', target),
              signal,
            );
            account();
            signal.throwIfAborted();
            return answer.content;
          },
          text,
        );
        signal.throwIfAborted();
        if (!grounded && axOnly) {
          if (currentFrame.ax?.menu) return end('paused', 'panel_restricted');
          if (model.continuous && proposed.verb === 'vision') route.requestVision(currentFrame);
          ledger.append('AX did not identify a unique target. No input sent. Use the full image.');
          requireVision = true;
          continue;
        }
        if (grounded?.verb === 'vision') throw new LiveFailure('invalid_command');
        if (!grounded && ++consecutiveMisses > 2) return end('paused', 'target_unresolved');
        const cmd =
          grounded ??
          ({
            kind: 'control',
            verb: 'escalate',
            args: { text: 'Target unresolved' },
            raw: 'Target unresolved. No input sent. Review a different approach.',
          } as const);
        if (cmd.verb === 'pause') return end('paused', 'model_pause', String(cmd.args.text));
        let cyclePeriod = 0;
        let recovery = false;
        if (cmd.verb !== 'wait') waits = 0;
        if (cmd.kind === 'gui') {
          stage = 'unknown_outcome';
          const result = await executor.execute(cmd, currentFrame, signal);
          if (result.dispatch) lastDispatch = result.dispatch;
          if (!result.ok) {
            const stale = isStaleContextError(result.error);
            if ((!stale && result.error !== 'invalid_control') || result.dispatch !== 'unattempted')
              return end(
                signal.aborted && result.error !== 'unknown_outcome' ? 'cancelled' : 'paused',
                result.error ?? 'unknown_outcome',
              );
            if (stale && ++consecutiveStaleContextSteps >= 3) return end('paused', 'stale_context');
            if (!stale && ++consecutiveMisses > 2) return end('paused', 'invalid_control');
            recovery = !stale || consecutiveStaleContextSteps >= 2;
            requireVision = true;
            decisions.recoveries++;
            ledger.append(
              'Skipped ' +
                (stale ? 'stale' : 'invalid') +
                ' action. No input sent. Reconsider the target on the new frame.',
            );
          } else {
            consecutiveStaleContextSteps = 0;
            actions++;
            consecutiveMisses = 0;
            cyclePeriod = cycleWindow.push(commandSignature(cmd.raw));
            ledger.append(cmd.raw + ' [' + result.dispatch + '] verify effect.');
          }
          signal.throwIfAborted();
          stage = 'no_fresh_frame';
          const before = currentFrame;
          currentFrame = await this.#postFrame(result, preStepLatestSeq);
          if (before.frameGen !== currentFrame.frameGen) {
            route = new ObservationRoute(text);
            cycleWindow.clear();
            cyclePeriod = 0;
          }
          ledger.record(result, before, currentFrame);
          // Repeating scroll across changing pages is progress. Keep the
          // guard armed when the list actually stops moving.
          if (
            cmd.verb === 'scroll' &&
            cyclePeriod === 1 &&
            (before.controls !== currentFrame.controls ||
              JSON.stringify(before.ocr) !== JSON.stringify(currentFrame.ocr))
          ) {
            cyclePeriod = 0;
            cycleWindow.clear();
            cycleWindow.push(commandSignature(cmd.raw));
          }
        } else if (cmd.verb === 'wait') {
          waits++;
          ledger.append(cmd.raw);
          await delay(Number(cmd.args.ms), undefined, { signal });
          stage = 'no_fresh_frame';
          currentFrame = await this.#refresh(currentFrame.ts, preStepLatestSeq);
        } else {
          if (!grounded) {
            decisions.recoveries++;
            stage = 'no_fresh_frame';
            currentFrame = await this.#refresh(currentFrame.ts, preStepLatestSeq);
          }
          ledger.append(cmd.raw);
        }
        const burstCapReached = burst >= maxBurst;
        const maxStepsReached = steps >= maxSteps;
        const stopFast =
          cmd.verb === 'done' ||
          cmd.verb === 'escalate' ||
          recovery ||
          waits >= 3 ||
          cyclePeriod > 0 ||
          burstCapReached ||
          maxStepsReached;
        if (!stopFast) continue;

        signal.throwIfAborted();
        if (cyclePeriod > 0)
          ledger.append('Repeated GUI action cycle detected. Verify the effect before proceeding.');
        if (cmd.verb === 'done' && isPrematureProgressDoneSummary(String(cmd.args.text)))
          ledger.append('Progress was reported as completion. Verify against the goal.');
        stage = 'model_failed';
        if (waits >= 3) ledger.append('Wait limit reached. Verify progress or change the plan.');
        // A model call can outlast the view it is trying to verify.
        if (Date.now() - currentFrame.ts > 5000) {
          stage = 'no_fresh_frame';
          currentFrame = await this.#refresh(currentFrame.ts, currentFrame.seq);
          stage = 'model_failed';
        }
        if (!currentFrame.jpeg) {
          stage = 'no_fresh_frame';
          currentFrame = await frames.withVision(currentFrame);
          stage = 'model_failed';
        }
        decisions.slow++;
        const review = await model.completeSlow(
          ledger.request(currentFrame, slowPrompt, 'review'),
          signal,
        );
        account();
        signal.throwIfAborted();
        stage = 'invalid_review';
        const decision = reflect(review.content);
        if (decision.taskCompleted) return end('completed', undefined, decision.userReply);
        if (!decision.shouldContinue || cyclePeriod > 0)
          return end('paused', cyclePeriod ? 'cycle' : 'review', decision.userReply);
        ledger.append('Plan: ' + decision.nextActionPlan);
        requireVision = true;
        waits = 0;
        burst = 0;
      }
      return end('max_steps', 'step_limit');
    } catch (error) {
      if (signal.aborted)
        return end('cancelled', signal.reason?.name === 'TimeoutError' ? 'timeout' : 'stopped');
      if (error instanceof LiveFailure) return end('paused', error.reason);
      if (error instanceof Error && error.name === 'TimeoutError') return end('paused', 'timeout');
      return end('failed', stage);
    } finally {
      try {
        await executor.releaseAll();
      } finally {
        await executor.endTask();
      }
    }
  }
}
