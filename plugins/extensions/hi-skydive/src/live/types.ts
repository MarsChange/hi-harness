// Adapted from Linger-Skydive 5486518c, Copyright (c) 2026 SimplexAI Labs. MIT, see LICENSE.linger.
import type { AXLabel } from '../ax-targets.js';
export class LiveFailure extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export interface LiveFrame {
  /** Monotonically increasing live sequence assigned at ingest. */
  seq: number;
  /** Wall-clock capture timestamp (ms since epoch). */
  ts: number;
  /** AX-only observations have no image and cannot authorize coordinates. */
  jpeg?: Uint8Array;
  /** The image is valid evidence but has no checked input mapping. */
  readOnly?: boolean;
  clickOnly?: true;
  closeRow?: number;
  /** In-window fractions for a verified attached panel, never a target ID. */
  panel?: { x: number; y: number; width: number; height: number; focused?: true; panelOnly?: true };
  ax?: {
    menu?: true;
    contextItem?: string;
    change: string;
    revision?: number;
    focused?: string;
    partial?: boolean;
    targets?: AXLabel[];
  };
  width: number;
  height: number;
  companionSeq: number;
  frameGen: number;
  /** Untrusted window evidence. Never includes the single-use input token. */
  controls: string;
  ocr: string[];
  labels: {
    text: string;
    x: number;
    y: number;
    width: number;
    height: number;
    confidence: number;
  }[];
  /** Password-field privacy flag: never attach to model turns. */
  secureInput?: boolean;
}

export interface LiveFreshFrameResult {
  frame?: LiveFrame;
  fresh: boolean;
}

export interface LiveFrameSource {
  latest(): LiveFrame | undefined;
  withVision(frame: LiveFrame): Promise<LiveFrame>;
  crop(
    frame: LiveFrame,
    x: number,
    y: number,
  ): Promise<{ frame: LiveFrame; left: number; top: number }>;
  waitFresh(afterTs: number, timeoutMs: number): Promise<LiveFreshFrameResult>;
  capture(): Promise<LiveFrame | undefined>;
}
export type LiveCommandKind = 'gui' | 'control';
export type LiveCommandArgValue = string | number | boolean | number[];

export interface LiveCommand {
  verb: string;
  kind: LiveCommandKind;
  args: Record<string, LiveCommandArgValue>;
  /** The original (normalised) source line. */
  raw: string;
}

export interface LiveActionResult {
  command: LiveCommand;
  ok: boolean;
  /** True when execution was skipped/preempted by burst cap, speech epoch, or visual change. */
  preempted?: boolean;
  error?: string;
  startedAt: number;
  finishedAt: number;
  dispatch?: 'sent' | 'executed' | 'unattempted' | 'unknown';
  settledFrameSeq?: number;
  panelPoint?: { x: number; y: number };
}
export interface LiveExecutor {
  execute(
    cmd: LiveCommand,
    frame: LiveFrame | undefined,
    signal: AbortSignal,
  ): Promise<LiveActionResult>;
  releaseAll(): Promise<void>;
  beginTask(): void;
  endTask(): Promise<void>;
}
export interface LiveRequest {
  mode: 'ax' | 'vision' | 'review' | 'crop';
  prompt: string;
  image?: string;
  axChange?: string;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  /** `cached_tokens` / `prompt_tokens_details.cached_tokens`. */
  cachedTokens?: number;
}

export interface LiveSlowCompletion {
  content: string;
  reasoning?: string;
  usage?: Usage;
  elapsedMs: number;
}

export interface LiveModel {
  readonly taskId: string;
  readonly continuous: boolean;
  streamFast(m: LiveRequest, s: AbortSignal): AsyncIterable<string>;
  completeSlow(m: LiveRequest, s: AbortSignal): Promise<LiveSlowCompletion>;
  readonly lastUsage?: Usage;
}
export type LiveTaskStatus =
  | 'completed'
  | 'paused'
  | 'cancelled'
  | 'superseded'
  | 'failed'
  | 'noop'
  | 'max_steps';

export interface LiveSlowDecision {
  taskCompleted: boolean;
  shouldContinue: boolean;
  nextActionPlan: string;
  userReply?: string;
}
