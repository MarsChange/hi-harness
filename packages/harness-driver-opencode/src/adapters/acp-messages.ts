import { constants as bufferConstants } from 'node:buffer';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { WorkspaceError } from '@hi-harness/harness-adapter/driver';
import type { OpenCodeAcpOptions } from '../contract.js';

const exec = promisify(execFile);
const nativeId = /^ses_[a-zA-Z0-9_-]+$/;
const part = z.object({
  type: z.string(),
  text: z.string().optional(),
  state: z
    .object({
      status: z.string(),
      metadata: z
        .object({
          toolCalls: z.array(z.object({ tool: z.string(), status: z.string() })).optional(),
        })
        .nullish(),
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
    })
    .optional(),
});
const nativeMessage = z.object({
  id: z.string(),
  type: z.string(),
  text: z.string().optional(),
  outcome: z.string().optional(),
  time: z.object({ created: z.number(), completed: z.number().optional() }),
  content: z.array(part).optional(),
});
// Drop reasoning, tool inputs and unrelated tool results as each native page is decoded.
const message = nativeMessage.transform(({ content, ...row }) => ({
  ...row,
  ...(row.type === 'assistant' && { output: assistantOutput(content) }),
}));
const infoSchema = z.object({
  id: z.string(),
  title: z.string().optional(),
  location: z.object({ directory: z.string() }).optional(),
  time: z.object({ updated: z.number() }),
});
const pageSchema = z.object({
  data: z.array(message),
  cursor: z.object({ next: z.string().nullish() }),
});
export type Message = z.infer<typeof message>;
const deliveredReply = z.object({
  status: z.literal('written'),
  expression: z.object({ conversation: z.string() }),
  deliveries: z.array(z.object({ channelId: z.string(), state: z.string() })),
});
async function query(options: OpenCodeAcpOptions, id: string, suffix = '', single = false) {
  if (!nativeId.test(id)) throw new WorkspaceError('rejected', 'Invalid OpenCode session ID');
  const { stdout } = await exec(
    options.command ?? 'opencode',
    [...(options.commandArgs ?? []), 'api', '--standalone', 'GET', '/api/session/' + id + suffix],
    {
      cwd: options.directory,
      env: options.env ?? process.env,
      timeout: options.timeoutMs ?? 15000,
      // A single native message can contain a large tool result. Larger batches retry at a smaller size.
      maxBuffer: single ? bufferConstants.MAX_STRING_LENGTH : 4 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return JSON.parse(stdout) as unknown;
}

export async function sessionInfo(options: OpenCodeAcpOptions, id: string) {
  try {
    const { data } = z.object({ data: infoSchema }).parse(await query(options, id));
    if (data.id === id) return data;
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
  }
  throw new WorkspaceError('unavailable', 'OpenCode transcript is unavailable');
}

export const positionSchema = z.object({
  token: z.string().nullable(),
  skip: z.number().int().nonnegative(),
  size: z.number().int().min(1).max(32),
});
export type Position = z.infer<typeof positionSchema>;
type NativeRow = { row: Message; after: Position | undefined };

export async function* nativeMessages(
  options: OpenCodeAcpOptions,
  id: string,
  order: 'asc' | 'desc',
  position: Position,
): AsyncGenerator<NativeRow> {
  let { token, skip, size } = position;
  const preferredSize = size;
  const visited = new Set<string>();
  for (;;) {
    const params = new URLSearchParams({
      limit: String(size),
      ...(token ? { cursor: token } : { order }),
    });
    let page;
    try {
      page = pageSchema.parse(await query(options, id, '/message?' + params, size === 1));
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' &&
        size > 1 &&
        !skip
      ) {
        size = Math.ceil(size / 2);
        continue;
      }
      throw new WorkspaceError('unavailable', 'OpenCode messages are unavailable');
    }
    if (token) visited.add(token);
    if (skip > page.data.length || (page.cursor.next && visited.has(page.cursor.next)))
      throw new WorkspaceError('rejected', 'Invalid or stale OpenCode history cursor');
    for (let i = skip; i < page.data.length; i++) {
      const after =
        i + 1 < page.data.length
          ? { token, skip: i + 1, size }
          : page.cursor.next
            ? { token: page.cursor.next, skip: 0, size }
            : undefined;
      yield { row: page.data[i]!, after };
    }
    if (!page.cursor.next || !page.data.length) return;
    token = page.cursor.next;
    skip = 0;
    size = Math.min(preferredSize, size * 2);
  }
}

function assistantOutput(content: z.infer<typeof nativeMessage>['content']) {
  const text: string[] = [];
  let requestedOutput = false;
  const delivered: string[] = [];
  for (const item of content ?? []) {
    if (item.type === 'text' && item.text) text.push(item.text);
    const tool = item.state;
    if (
      item.type !== 'tool' ||
      !tool?.metadata?.toolCalls?.some((call) => call.tool === 'hh.request_output')
    )
      continue;
    requestedOutput = true;
    if (tool.status !== 'completed') continue;
    for (const result of tool.content ?? []) {
      for (const line of result.text?.split('\n') ?? []) {
        if (!line.startsWith('{')) continue;
        try {
          const receipt = deliveredReply.safeParse(JSON.parse(line));
          if (
            receipt.success &&
            receipt.data.deliveries.some(
              (d) => d.channelId === 'conversation' && d.state === 'written',
            )
          )
            delivered.push(receipt.data.expression.conversation);
        } catch {
          /* Native tool logs may contain ordinary text. */
        }
      }
    }
  }
  return { requestedOutput, text: text.join(''), delivered };
}
