import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [root, scenario, ...args] = process.argv.slice(2);
const auth = join(root, 'signed-in');
const signedIn = () =>
  scenario === 'ready' ||
  scenario === 'no-image' ||
  scenario === 'v2' ||
  scenario === 'rpc-error' ||
  scenario === 'quota-403' ||
  scenario === 'forbidden-403' ||
  existsSync(auth);
if (args[0] === 'status') {
  console.log(JSON.stringify({ logged_in: signedIn(), username: 'private-user' }));
  process.exit(0);
}
if (args[0] === 'login') {
  console.log('https://example.invalid/private-login');
  if (scenario === 'wait') setInterval(() => {}, 1000);
  else {
    writeFileSync(auth, 'ok');
    process.exit(0);
  }
} else if (!args.includes('--acp')) process.exit(1);

const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const model = option('--model') ?? 'auto';
const effort = option('--reasoning-effort') ?? 'xhigh';
const send = (msg) => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }));
let sessionId, server, promptId, pending, cancelMode;
function text(value) {
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } },
    },
  });
}
function finish(value) {
  text(value);
  send({ id: promptId, result: { stopReason: 'end_turn' } });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id, result } = JSON.parse(line);
  if (method) appendFileSync(join(root, 'methods'), method + '\n');
  if (method === 'initialize') {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: {
          name: scenario === 'wrong' ? 'qoder-cli' : 'qoder-cli-cn',
          version: scenario === 'v2' ? '1.3.0' : '1.2.3',
        },
        agentCapabilities: {
          sessionCapabilities: { resume: {}, close: {}, delete: {} },
          mcpCapabilities: { http: true },
          promptCapabilities: { image: scenario !== 'no-image' },
        },
      },
    });
  } else if (method === 'session/new' || method === 'session/resume') {
    if (scenario === 'rpc-error') {
      send({ id, error: { code: -32603, message: 'Internal backend error' } });
      continue;
    }
    if (scenario === 'quota-403') {
      send({
        id,
        error: { code: 403, message: 'Quota exhausted; pricingUrl: https://qoder.com/pricing' },
      });
      continue;
    }
    if (scenario === 'forbidden-403') {
      send({ id, error: { code: 403, message: 'Forbidden: invalid credentials' } });
      continue;
    }
    if (!signedIn()) {
      send({ id, error: { code: -32000, message: 'Authentication required' } });
      continue;
    }
    sessionId = params.sessionId ?? randomUUID();
    if (params.sessionId && !existsSync(join(root, sessionId))) {
      send({
        id,
        error: {
          code: -32602,
          message: 'Invalid session identifier',
          data: { code: 'INVALID_SESSION_IDENTIFIER' },
        },
      });
      continue;
    }
    server = params.mcpServers[0];
    send({
      id,
      result: {
        ...(!params.sessionId && { sessionId }),
        models: {
          currentModelId: model === 'ignored' ? 'auto' : model,
          availableModels: ['auto', 'qfmodel', 'dfmodel'].map((modelId) => ({
            modelId,
            name: modelId,
          })),
        },
        modes: {
          currentModeId: option('--permission-mode'),
          availableModes: [{ id: 'default' }, { id: 'auto' }],
        },
        configOptions:
          model === 'auto'
            ? []
            : [
                {
                  id: 'reasoning_effort',
                  category: 'thought_level',
                  currentValue: effort === 'invalid' ? 'low' : effort,
                  options: [{ value: 'low' }, { value: 'high' }],
                },
              ],
      },
    });
  } else if (method === 'session/close' || method === 'session/delete') {
    send({ id, result: {} });
  } else if (method === 'session/prompt') {
    promptId = id;
    cancelMode = undefined;
    writeFileSync(join(root, sessionId), 'ok');
    const textBlocks = params.prompt.filter((b) => b.type === 'text').map((b) => b.text);
    const input = textBlocks.at(-1);
    appendFileSync(join(root, 'prompts.jsonl'), JSON.stringify(textBlocks.join('\n')) + '\n');
    const link = params.prompt.find((b) => b.type === 'resource_link');
    // Restored HH history can contain older tool requests before the current turn.
    const mcpMatch = [...input.matchAll(/CALL_MCP:([a-zA-Z0-9_]+):(\{[^\n]*\})/g)].at(-1);
    if (input.includes('HH_SIMULATE_DISCONNECT')) {
      appendFileSync(join(root, 'effects'), 'once\n');
      process.exit(1);
    }
    if (input.includes('IGNORE_CANCEL')) {
      cancelMode = 'ignore';
      text('partial');
    } else if (input.includes('DISCONNECT_ON_CANCEL')) {
      cancelMode = 'disconnect';
      text('partial');
    } else if (mcpMatch) {
      pending = { tool: mcpMatch[1], arguments: JSON.parse(mcpMatch[2]) };
      send({
        id: 'approval',
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: {
            toolCallId: randomUUID(),
            title: `Allow MCP tool hh/${pending.tool}?`,
            kind: 'other',
            rawInput: { toolName: `mcp__hh__${pending.tool}`, arguments: pending.arguments },
          },
          options: [
            { optionId: 'reject', kind: 'reject_once' },
            { optionId: 'allow', kind: 'allow_once' },
          ],
        },
      });
    } else if (input === 'FAIL_QUOTA_403') {
      send({
        id,
        error: { code: 403, message: 'Access denied; pricingUrl: https://qoder.com/pricing' },
      });
    } else if (input === 'FAIL_FORBIDDEN_403') {
      send({ id, error: { code: 403, message: 'Forbidden' } });
    } else if (input === 'FAIL_RATE_429') {
      send({ id, error: { code: 429, message: 'Too many requests' } });
    } else if (input === 'FAIL_UNAVAILABLE_503') {
      send({ id, error: { code: 503, message: 'Service unavailable' } });
    } else if (input === 'FAIL_NOT_FOUND_404') {
      send({ id, error: { code: 404, message: 'Model not found' } });
    } else if (input === 'FAIL_CONTEXT') {
      send({ id, error: { code: -32000, message: 'Input exceeds context token limit' } });
    } else if (input === 'STREAM' || input.includes('HH_TEST_ACK_CANCEL')) text('partial');
    else if (input === 'MARK' || input === 'DISCONNECT') {
      pending = input;
      send({
        id: 'approval',
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: {
            toolCallId: randomUUID(),
            title: 'Allow MCP tool hh/record_marker?',
            kind: 'other',
            rawInput: { toolName: 'mcp__hh__record_marker', arguments: {} },
          },
          options: [
            { optionId: 'reject', kind: 'reject_once' },
            { optionId: 'allow', kind: 'allow_once' },
          ],
        },
      });
    } else
      finish([model, effort, option('--permission-mode'), link?.name].filter(Boolean).join(' '));
  } else if (id === 'approval') {
    if (result.outcome.optionId !== 'allow') {
      finish('denied');
      continue;
    }
    const toolName = typeof pending === 'object' ? pending.tool : 'record_marker';
    const toolArgs = typeof pending === 'object' ? pending.arguments : {};
    const response = await fetch(server.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: toolName, arguments: toolArgs },
      }),
    });
    const reply = await response.json();
    if (pending === 'DISCONNECT') process.exit(1);
    finish(reply.result?.content?.[0]?.text ?? JSON.stringify(reply));
  } else if (method === 'session/cancel') {
    if (cancelMode === 'ignore') continue;
    if (cancelMode === 'disconnect') process.exit(1);
    send({ id: promptId, result: { stopReason: 'cancelled' } });
  } else send({ id, error: { code: -32601, message: 'Unsupported method' } });
}
