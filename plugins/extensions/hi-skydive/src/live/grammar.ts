// Adapted from Linger-Skydive 5486518c, Copyright (c) 2026 SimplexAI Labs. MIT, see LICENSE.linger.
import type { LiveCommand } from './types.js';

// Keep the upstream incremental line boundary, but reject an entire turn
// containing more than one command, including control-command suffixes.
export class LiveGrammarParser {
  #buffer = '';
  feed(delta: string): LiveCommand[] {
    if (!delta) return [];
    this.#buffer += delta;
    const out: LiveCommand[] = [];
    let nl = this.#buffer.indexOf('\n');
    while (nl !== -1) {
      const line = this.#buffer.slice(0, nl);
      this.#buffer = this.#buffer.slice(nl + 1);
      this.#consume(line, out);
      nl = this.#buffer.indexOf('\n');
    }
    return out;
  }

  flush(): LiveCommand[] {
    const tail = this.#buffer;
    this.#buffer = '';
    const out: LiveCommand[] = [];
    if (tail.trim()) this.#consume(tail, out);
    return out;
  }
  #consume(rawLine: string, out: LiveCommand[]) {
    const raw = rawLine.trim();
    if (!raw) return;
    const verb = raw.split(/\s/, 1)[0]!;
    const rest = raw.slice(verb.length).trim();
    const args: LiveCommand['args'] = {};
    const numbers = (...keys: string[]) => {
      const values = rest.split(/\s+/);
      if (values.length !== keys.length) throw Error('invalid_command');
      for (const [i, value] of values.entries()) {
        if (!/^-?\d{1,5}$/.test(value)) throw Error('invalid_command');
        args[keys[i]!] = Number(value);
      }
    };
    let kind: LiveCommand['kind'] = 'gui';
    switch (verb) {
      case 'click':
      case 'double_click':
      case 'right_click':
        numbers('x', 'y');
        break;
      case 'vision':
        if (rest) throw Error('invalid_command');
        kind = 'control';
        break;
      case 'locate': {
        const match = /^(\d{1,5})\s+(\d{1,5})\s+(.+)$/.exec(rest);
        if (!match) throw Error('invalid_command');
        const target: unknown = JSON.parse(match[3]!);
        if (typeof target !== 'string' || !target.trim() || target.length > 240)
          throw Error('invalid_command');
        args.x = Number(match[1]);
        args.y = Number(match[2]);
        args.text = target;
        break;
      }
      case 'click_row':
        numbers('row');
        break;
      case 'drag':
        numbers('x', 'y', 'toX', 'toY');
        break;
      case 'scroll':
        numbers('x', 'y', 'dx', 'dy');
        break;
      case 'press':
      case 'hotkey':
        if (!/^[a-zA-Z_+]{1,20}$/.test(rest)) throw Error('invalid_command');
        args.key = rest.toLowerCase();
        break;
      case 'wait':
        kind = 'control';
        numbers('ms');
        if (Number(args.ms) < 50 || Number(args.ms) > 2000) throw Error('invalid_command');
        break;
      case 'click_label':
      case 'type':
      case 'done':
      case 'pause':
      case 'escalate': {
        if (verb !== 'type' && verb !== 'click_label') kind = 'control';
        const text: unknown = JSON.parse(rest);
        if (typeof text !== 'string' || !text.trim() || text.length > 4096)
          throw Error('invalid_command');
        args.text = text;
        break;
      }
      default:
        throw Error('invalid_command');
    }
    out.push({ verb, kind, args, raw });
  }
}
