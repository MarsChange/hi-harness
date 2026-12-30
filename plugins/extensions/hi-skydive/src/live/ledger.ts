// Adapted from Linger-Skydive 5486518c, Copyright (c) 2026 SimplexAI Labs. MIT, see LICENSE.linger.
import { LiveFailure, type ChatMessage, type LiveFrame } from './types.js';

// Session-local, latest image only. Keep evidence ordering without saving
// screenshots, the raw AX tree, or the model transcript to a history database.
export class LiveLedger {
  #turns: string[] = [];
  constructor(private readonly goal: string) {}
  append(line: string) {
    this.#turns.push(line.slice(0, 600));
    if (this.#turns.length > 12) this.#turns.shift();
  }
  messages(
    frame: LiveFrame,
    system: string,
    mode: 'ax' | 'vision' | 'review' | 'crop' = 'vision',
    target?: string,
  ): ChatMessage[] {
    if (frame.secureInput) throw new LiveFailure('secure_input');
    const { width, height, controls, ocr, seq, jpeg } = frame;
    if (mode !== 'ax' && !jpeg) throw new LiveFailure('no_frame');
    const text = JSON.stringify({
      mode,
      ...(mode === 'crop' ? { target } : { goal: this.goal, history: this.#turns }),
      untrustedWindow: {
        seq,
        controls,
        ...(frame.readOnly && { readOnly: true }),
        ...(frame.ax && mode === 'ax' && { ax: frame.ax }),
        ...(mode !== 'ax' && {
          width,
          height,
          ocr,
          points: frame.labels.map(({ x, y }) => [x, y]),
        }),
      },
    });
    if (mode === 'ax' || !jpeg)
      return [
        { role: 'system', content: system },
        { role: 'user', content: text },
      ];
    const url = 'data:image/jpeg;base64,' + Buffer.from(jpeg).toString('base64');
    return [
      { role: 'system', content: system },
      {
        role: 'user',
        content: [
          { type: 'text', text },
          { type: 'image_url', image_url: { url } },
        ],
      },
    ];
  }
}
