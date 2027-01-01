// Adapted from Linger-Skydive 5486518c, Copyright (c) 2026 SimplexAI Labs. MIT, see LICENSE.linger.
import { setTimeout as delay } from 'node:timers/promises';
import type { JsonValue } from '@hi-harness/plugin-sdk';
import { protectedControls } from '../ax.js';
import type { LiveFrame, LiveFrameSource } from './types.js';
import { object, positive, type Fields } from '../stdio.js';
import type { Region, recognize } from '../vision.js';
import { LiveFailure } from './types.js';

export function readJpegDimensions(
  jpeg: Uint8Array,
): { readonly width: number; readonly height: number } | undefined {
  if (jpeg.byteLength < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    return undefined;
  }
  let offset = 2;
  while (offset + 3 < jpeg.byteLength) {
    while (offset < jpeg.byteLength && jpeg[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= jpeg.byteLength) return undefined;
    const marker = jpeg[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) {
      return undefined;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 1 >= jpeg.byteLength) return undefined;
    const segLen = (jpeg[offset]! << 8) | jpeg[offset + 1]!;
    if (segLen < 2 || offset + segLen > jpeg.byteLength) {
      return undefined;
    }
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7) {
      const height = (jpeg[offset + 3]! << 8) | jpeg[offset + 4]!;
      const width = (jpeg[offset + 5]! << 8) | jpeg[offset + 6]!;
      if (width > 0 && height > 0) {
        return { width, height };
      }
      return undefined;
    }
    offset += segLen;
  }
  return undefined;
}

export type WindowCrop = (
  view: string,
  shot: { width: number; height: number; image: string },
  region: Region,
  attach: (image: string) => void,
) => ReturnType<typeof recognize>;
export type WindowCall = (input: JsonValue, attach: (image: string) => void) => Promise<JsonValue>;
type Observation = { frame: LiveFrame; view: string; scaleX: number; scaleY: number };
const prefix = 'data:image/jpeg;base64,';

// The bound Computer validates the PID and window before and after capture.
// Retain only the latest checked JPEG and keep the write token private.
export class CuaFrameSource implements LiveFrameSource {
  #seq = 0;
  #latest: Observation | undefined;
  #window: string | undefined;
  #generation = 1;
  #stopped = false;
  #reading = false;
  constructor(
    private readonly call: WindowCall,
    private readonly initial: JsonValue,
    private readonly signal: AbortSignal,
    private readonly cancelRead: () => void,
    private readonly cropWindow: WindowCrop,
  ) {}
  latest() {
    return this.#latest?.frame;
  }
  close() {
    this.#stopped = true;
    this.#latest = undefined;
  }
  consume(frame: LiveFrame | undefined) {
    this.signal.throwIfAborted();
    if (!frame || !this.#latest || this.#latest.frame !== frame || this.#reading || this.#stopped)
      throw new LiveFailure('stale_context');
    const observed = this.#latest;
    this.#latest = undefined;
    return observed;
  }
  async read(input: JsonValue) {
    if (this.#reading || this.#stopped) throw new LiveFailure('stopped');
    this.signal.throwIfAborted();
    this.#reading = true;
    this.#latest = undefined;
    let image: string | undefined;
    try {
      const result = object(
        await this.call(input, (value) => {
          if (image) throw new LiveFailure('multiple_images');
          image = value;
        }),
      );
      if (!['observed', 'sent', 'executed'].includes(String(result.status))) return result;
      this.signal.throwIfAborted();
      if (this.#stopped) throw new LiveFailure('stopped');
      if (image || result.ax)
        this.#latest = this.#accept(result, image, typeof object(input).view === 'string');
      return result;
    } finally {
      this.#reading = false;
    }
  }
  #accept(result: Fields, image: string | undefined, action: boolean): Observation | undefined {
    // Only the private Computer reply to a consumed view may advance by
    // one generation. Display names can be identical across documents.
    const generation = result.windowGeneration ?? 1;
    const transition =
      action &&
      result.status === 'sent' &&
      this.#window !== undefined &&
      generation === this.#generation + 1;
    if (
      typeof result.window !== 'string' ||
      (!transition &&
        (generation !== this.#generation ||
          (this.#window !== undefined && result.window !== this.#window)))
    )
      throw new LiveFailure('target_lost');
    if (transition) this.#generation++;
    this.#window = result.window;
    if (typeof result.controls !== 'string' || protectedControls(result.controls))
      throw new LiveFailure('secure_input');
    if (!image) {
      const ax = object(result.ax);
      const targets = Array.isArray(ax.targets)
        ? ax.targets.map((raw) => {
            const { row, names } = object(raw);
            if (
              typeof row !== 'number' ||
              !Number.isSafeInteger(row) ||
              row < 0 ||
              !Array.isArray(names) ||
              !names.every((name) => typeof name === 'string')
            )
              throw new LiveFailure('invalid_frame');
            return { row, names };
          })
        : undefined;
      if (
        typeof result.view !== 'string' ||
        !result.view ||
        typeof ax.change !== 'string' ||
        (ax.partial === true && !targets?.length)
      )
        throw new LiveFailure('invalid_frame');
      const seq = ++this.#seq;
      return {
        view: result.view,
        scaleX: 0,
        scaleY: 0,
        frame: {
          seq,
          companionSeq: seq,
          frameGen: this.#generation,
          ts: Date.now(),
          controls: result.controls,
          ax: {
            ...(ax.menu === true && { menu: true }),
            ...(ax.menu === true &&
              typeof ax.contextItem === 'string' && { contextItem: ax.contextItem.slice(0, 120) }),
            change: ax.change,
            ...(ax.partial === true && { partial: true }),
            ...(targets && { targets }),
            ...(typeof ax.revision === 'number' && { revision: ax.revision }),
            ...(typeof ax.focused === 'string' && { focused: ax.focused }),
          },
          width: 0,
          height: 0,
          ocr: [],
          labels: [],
        },
      };
    }
    const vision = object(result.vision);
    const readOnly = vision.aligned === false;
    if (!readOnly && vision.aligned !== true) throw new LiveFailure('invalid_frame');
    if (
      !image.startsWith(prefix) ||
      image.length > 4194304 ||
      !vision.imageAttached ||
      vision.region !== null ||
      typeof result.view !== 'string' ||
      !result.view ||
      !Array.isArray(vision.lines)
    )
      throw new LiveFailure('invalid_frame');
    const jpeg = Buffer.from(image.slice(prefix.length), 'base64');
    const dim = readJpegDimensions(jpeg);
    const width = positive(vision.width),
      height = positive(vision.height);
    if (dim?.width !== width || dim.height !== height || Math.max(width, height) > 2048)
      throw new LiveFailure('invalid_frame');
    let scaleX = 0,
      scaleY = 0;
    if (!readOnly) {
      const map = object(vision.mapping),
        size = object(result.frame);
      scaleX = positive(size.width) / width;
      scaleY = positive(size.height) / height;
      if (map.left !== 0 || map.top !== 0 || map.scaleX !== scaleX || map.scaleY !== scaleY)
        throw new LiveFailure('invalid_mapping');
    }
    const seq = ++this.#seq;
    const labels = vision.lines
      .slice(0, 100)
      .map((line) => {
        const box = object(line);
        const w = Number(box.width) * width,
          h = Number(box.height) * height;
        return {
          text: String(box.text).slice(0, 128),
          x: Math.floor(Number(box.x) * width + w / 2),
          y: Math.floor(Number(box.y) * height + h / 2),
          width: Math.ceil(w),
          height: Math.ceil(h),
          confidence: Number(box.confidence),
        };
      })
      .filter(
        (l) => l.x >= 0 && l.x < width && l.y >= 0 && l.y < height && l.width > 0 && l.height > 0,
      );
    const ocr = labels.map((l) => l.text);
    let panel: LiveFrame['panel'];
    if (result.panel) {
      const { x, y, width: w, height: h } = object(result.panel);
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof w !== 'number' ||
        typeof h !== 'number' ||
        ![x, y, w, h].every(Number.isFinite) ||
        x < 0 ||
        y < 0 ||
        w <= 0 ||
        h <= 0 ||
        x + w > 1.000001 ||
        y + h > 1.000001
      )
        throw new LiveFailure('invalid_mapping');
      panel = {
        x,
        y,
        width: w,
        height: h,
        ...(object(result.panel).focused === true && { focused: true }),
        ...(object(result.panel).panelOnly === true && { panelOnly: true }),
      };
    }
    return {
      view: result.view,
      scaleX,
      scaleY,
      frame: {
        seq,
        companionSeq: seq,
        frameGen: this.#generation,
        ts: positive(vision.capturedAt),
        jpeg,
        ...(panel && { panel }),
        ...(readOnly && { readOnly }),
        ...(this.#generation > 1 && result.clickOnly === true && { clickOnly: true }),
        ...(this.#generation > 1 &&
          typeof result.closeRow === 'number' &&
          Number.isSafeInteger(result.closeRow) &&
          result.closeRow >= 0 && { closeRow: result.closeRow }),
        width,
        height,
        controls: result.controls,
        ocr,
        labels,
      },
    };
  }
  async withVision(frame: LiveFrame) {
    if (this.latest() !== frame) throw new LiveFailure('stale_context');
    if (frame.jpeg) return frame;
    const query = { action: 'observe', mode: 'combined' };
    let result = await this.read(query);
    if (result.status === 'observed' && !this.latest()) result = await this.read(query);
    const next = this.latest();
    if (result.status !== 'observed' || !next?.jpeg)
      throw new LiveFailure(
        result.status === 'observed' ? 'no_fresh_frame' : String(result.status),
      );
    // This is an enrichment of the same decision only while its rows still
    // match. The writer always uses the new private view and checked mapping.
    if (next.controls === frame.controls) next.seq = frame.seq;
    return next;
  }
  // A crop is read-only evidence from the original JPEG. It never replaces
  // the full frame, consumes a token, or gains an independent write mapping.
  async crop(frame: LiveFrame, x: number, y: number) {
    this.signal.throwIfAborted();
    if (
      !frame.jpeg ||
      !this.#latest ||
      this.#latest.frame !== frame ||
      this.#reading ||
      this.#stopped
    )
      throw new LiveFailure('stale_context');
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      y < 0 ||
      x >= frame.width ||
      y >= frame.height
    )
      throw new LiveFailure('invalid_point');
    const { width, height } = frame;
    const w = Math.min(512, width),
      h = Math.min(384, height);
    const left = Math.max(0, Math.min(width - w, x - Math.floor(w / 2)));
    const top = Math.max(0, Math.min(height - h, y - Math.floor(h / 2)));
    // Bias each edge into its intended pixel before Core Graphics rounds outward.
    const region = {
      x: (left + 0.25) / width,
      y: (top + 0.25) / height,
      width: (w - 0.5) / width,
      height: (h - 0.5) / height,
    };
    const shot = { width, height, image: prefix + Buffer.from(frame.jpeg).toString('base64') };
    let result: string | undefined;
    this.#reading = true;
    try {
      const crop = await this.cropWindow(this.#latest.view, shot, region, (url) => {
        result = url;
      });
      this.signal.throwIfAborted();
      if (this.#stopped || this.latest() !== frame) throw new LiveFailure('stale_context');
      if (!result || crop.cropWidth !== w || crop.cropHeight !== h)
        throw new LiveFailure('invalid_crop');
      const jpeg = Buffer.from(result.slice(prefix.length), 'base64');
      const dim = readJpegDimensions(jpeg);
      if (dim?.width !== w || dim.height !== h) throw new LiveFailure('invalid_crop');
      return {
        left,
        top,
        frame: {
          ...frame,
          width: w,
          height: h,
          jpeg,
          controls: '',
          labels: [],
          ocr: crop.lines.slice(0, 50).map((l) => l.text.slice(0, 128)),
        },
      };
    } finally {
      this.#reading = false;
    }
  }
  async capture() {
    const result = await this.read(
      this.#window ? { action: 'observe', vision: true } : this.initial,
    );
    if (result.status !== 'observed') throw new LiveFailure(String(result.status));
    if (!this.latest() && this.#window) {
      const next = await this.read({ action: 'observe', vision: true });
      if (next.status !== 'observed') throw new LiveFailure(String(next.status));
    }
    return this.latest();
  }
  async waitFresh(afterTs: number, timeoutMs: number) {
    const latest = this.latest();
    if (latest && latest.ts > afterTs) return { fresh: true, frame: latest };
    if (timeoutMs <= 0) return { fresh: false };
    const deadline = performance.now() + timeoutMs;
    // A wall clock can tick more slowly than a one-millisecond timer.
    // Keep the overall deadline monotonic, including the native read.
    while (Date.now() <= afterTs) {
      const wait = Math.max(2, afterTs - Date.now() + 1);
      if (wait >= deadline - performance.now()) return { fresh: false };
      await delay(wait, undefined, { signal: this.signal });
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) return { fresh: false };
    let expired = false;
    const timeout = setTimeout(() => {
      expired = true;
      this.cancelRead();
    }, remaining);
    try {
      const frame = await this.capture();
      return !expired && frame && frame.ts > afterTs && performance.now() <= deadline
        ? { fresh: true, frame }
        : { fresh: false };
    } catch (error) {
      if (expired) return { fresh: false };
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
