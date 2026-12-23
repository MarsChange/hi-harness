import {
  AcpRpcError,
  AcpSessionDriver,
  AcpTransportError,
  extractAcpModels,
  asAcpRecord,
  findAcpModelConfig,
  type AcpClient,
  type AcpModeInfo,
  type AcpSessionResult,
  type AcpStartOptions,
} from '@hi-harness/harness-adapter/driver-acp';
import {
  ModelSwitchBusyError,
  type ModelSelection,
  type RunFailureReason,
  type Snapshot,
} from '@hi-harness/harness-adapter/driver';
import type { QoderCnOptions } from './contract.js';
export type { QoderCnOptions } from './contract.js';

// CLI 1.2.3 reports thought_level only for the active model. Starting a probe
// for each entry would create a process and a native session per menu item.
// These are the observed choices for that release, with the default first.
const efforts123: Record<string, readonly string[]> = {
  qmodel_latest: ['xhigh', 'high', 'low', 'none'],
  qmodel_38max: ['xhigh', 'low', 'medium', 'none'],
  qfmodel: ['xhigh', 'low', 'medium', 'none'],
  mmodel_latest: ['xhigh', 'high', 'low', 'max', 'medium'],
  mmodel: ['xhigh', 'high', 'low', 'max', 'medium'],
  jmodel: ['xhigh', 'high', 'max', 'low', 'medium', 'none'],
  dmodel: ['high', 'max', 'none'],
  dfmodel: ['high', 'max', 'low', 'none'],
  gmodel_latest: ['high', 'low', 'max'],
  gmodel: ['high', 'low', 'max'],
  gfmodel: ['high', 'max'],
  kmodel_latest: ['high', 'low', 'max'],
  kmodel: ['high', 'low', 'max'],
  xmodel: ['high', 'low', 'medium', 'none'],
};

function effort(result: AcpSessionResult) {
  return result.configOptions?.find(
    (option) => option.category === 'thought_level' || option.id === 'reasoning_effort',
  );
}

export class QoderCnDriver extends AcpSessionDriver {
  private readonly probeOnly: boolean;
  private version?: string;

  constructor(options: QoderCnOptions) {
    super('qodercn', options, 'qodercn', 'Qoder CN');
    this.probeOnly = options.probeOnly === true;
  }

  protected override async buildEnv(
    signal: AbortSignal | undefined,
    sessionEnv: Snapshot['env'],
    cwd: string,
  ): Promise<NodeJS.ProcessEnv> {
    // Keep discovery strictly inside the caller's allowlisted environment.
    if (this.probeOnly && this.options.env) {
      return { ...this.options.env, ...sessionEnv };
    }
    return super.buildEnv(signal, sessionEnv, cwd);
  }

  protected override buildStartArgs({
    modelId,
    reasoningEffort,
    permission,
  }: {
    modelId?: string;
    reasoningEffort?: string;
    permission?: Snapshot['permission'];
  }) {
    return [
      ...(this.options.commandArgs ?? []),
      '--acp',
      '--permission-mode',
      this.mapPermissionMode(permission),
      ...(modelId ? ['--model', modelId] : []),
      ...(reasoningEffort ? ['--reasoning-effort', reasoningEffort] : []),
    ];
  }

  protected override async launchClient(options: AcpStartOptions) {
    const started = await super.launchClient(options);
    const { agentInfo, agentCapabilities } = started.info;
    if (agentInfo?.name !== 'qoder-cli-cn' || !agentCapabilities?.sessionCapabilities?.resume) {
      await started.client.stop();
      throw new Error('Expected a Qoder CN CLI with ACP session resume');
    }
    if (agentInfo.version) this.version = agentInfo.version;
    return started;
  }

  override async describe() {
    const info = await super.describe();
    if (this.disposed) return { ...info, availability: 'unavailable' as const };
    if (!this.probeOnly && info.availability === 'ready') {
      try {
        if (!(await this.listModels()).length)
          return { ...info, availability: 'unavailable' as const };
      } catch {
        return { ...info, availability: 'unavailable' as const };
      }
    }
    return info;
  }

  override async describeCapabilities() {
    const info = await super.describeCapabilities();
    const model = info.configuration.find((config) => config.name === 'model');
    if (model)
      model.schema.properties = { id: { type: 'string' }, reasoningEffort: { type: 'string' } };
    return info;
  }

  protected override isExpectedAuthDiscoveryError(error: AcpRpcError) {
    if (this.mapFailureReason(error) === 'model_quota_exhausted') return false;
    return this.mapFailureReason(error) === 'model_authorization_failed';
  }

  protected override mapFailureReason(error: unknown): RunFailureReason {
    if (error instanceof AcpTransportError) return error.reason;
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof AcpRpcError ? error.code : undefined;
    if (
      (code === 403 && /pricingUrl/i.test(message)) ||
      /quota|exhausted|billing|credit|pricing|limit:\s*0\b/i.test(message)
    )
      return 'model_quota_exhausted';
    if (
      (code === -32000 && /authenticat|sign in|login/i.test(message)) ||
      code === 401 ||
      code === 403 ||
      /unauth|forbidden|login|sign in|api key|authenticat/i.test(message)
    )
      return 'model_authorization_failed';
    if (code === 429 || /rate.?limit|too many requests/i.test(message)) return 'model_rate_limited';
    if (code === 503 || /service unavailable|overloaded|high demand/i.test(message))
      return 'model_service_unavailable';
    if (code === 404 || /model.*not found|unsupported model|no longer available/i.test(message))
      return 'model_request_rejected';
    if (/context|token.?limit|too long/i.test(message)) return 'model_context_exceeded';
    return super.mapFailureReason(error);
  }

  protected override async resolveDiscoveredModels(created: AcpSessionResult) {
    const thought = effort(created);
    const advertised = thought?.options
      ?.flatMap((entry) => ('options' in entry ? entry.options : [entry]))
      .map((option) => option.value);
    const models = extractAcpModels(created).map((model) => {
      const choices = model.isDefault
        ? advertised
        : this.version === '1.2.3' && Object.hasOwn(efforts123, model.id)
          ? efforts123[model.id]
          : undefined;
      const selected = model.isDefault ? thought?.currentValue : choices?.[0];
      return {
        ...model,
        ...(choices?.length && {
          reasoningEfforts: choices,
          ...(selected && choices.includes(selected) && { defaultReasoningEffort: selected }),
        }),
      };
    });
    return { models, cacheable: models.length > 0 };
  }

  protected override supportsNativeSystemPromptAppend() {
    return false;
  }
  protected override mapPermissionMode(permission: Snapshot['permission']) {
    return permission === 'auto' ? 'auto' : 'default';
  }
  // Qoder asks before calling the loopback MCP server. Keep this decision visible.
  protected override isHostMcpToolCall() {
    return false;
  }

  protected override validateSessionStart(result: AcpSessionResult, snapshot: Snapshot) {
    const model = snapshot.model?.id ?? this.options.model;
    if (
      model &&
      (result.models?.currentModelId ?? findAcpModelConfig(result)?.currentValue) !== model
    )
      throw new Error('Qoder CN did not accept the requested model');
    const expected = snapshot.model?.reasoningEffort;
    if (expected && effort(result)?.currentValue !== expected)
      throw new Error('Qoder CN did not accept the requested reasoning effort');
  }

  // session/set_model, session/set_config_option and session/set_mode can persist
  // user-wide settings. Never fall back to those methods if the CLI ignores a launch argument.
  protected override async applySessionModel(): Promise<void> {
    throw new Error('Qoder CN did not accept the requested model');
  }

  protected override async applySessionMode(
    _client: AcpClient,
    _nativeId: string,
    permission: Snapshot['permission'],
    _availableModes?: readonly AcpModeInfo[],
    currentModeId?: string,
  ): Promise<void> {
    const expected = this.mapPermissionMode(permission);
    if (currentModeId && currentModeId !== expected)
      throw new Error('Qoder CN did not accept the requested permission mode');
  }

  override async resume(id: string, snapshot: Snapshot) {
    const session = this.sessions.get(id);
    const preservedKinds =
      session &&
      (session.snapshot.permission !== snapshot.permission ||
        session.snapshot.model?.id !== snapshot.model?.id ||
        session.snapshot.model?.reasoningEffort !== snapshot.model?.reasoningEffort) &&
      session.snapshot.permission === snapshot.permission &&
      session.allowedKinds.size
        ? new Set(session.allowedKinds)
        : undefined;
    if (
      session &&
      (session.snapshot.permission !== snapshot.permission ||
        session.snapshot.model?.id !== snapshot.model?.id ||
        session.snapshot.model?.reasoningEffort !== snapshot.model?.reasoningEffort)
    ) {
      if (session.run) throw new ModelSwitchBusyError();
      await this.close(id);
    }
    try {
      await super.resume(id, snapshot);
      if (preservedKinds) {
        const reopened = this.sessions.get(id);
        if (reopened) {
          for (const kind of preservedKinds) reopened.allowedKinds.add(kind);
        }
      }
    } catch (error) {
      if (
        error instanceof AcpRpcError &&
        asAcpRecord(error.data)?.code === 'INVALID_SESSION_IDENTIFIER'
      )
        throw new Error('runtime_session_validation_unavailable');
      throw error;
    }
  }

  // Reconnect an idle peer before dispatch. Never replay a prompt after a lost reply.
  async prepareRun(id: string) {
    const session = this.sessions.get(id);
    if (!session) throw new Error('Native session not found');
    if (session.quarantined) throw new Error('Qoder CN session retired after cancellation');
    if (!session.client.alive) await this.resume(id, session.snapshot);
  }

  override async setModel(id: string, model?: ModelSelection) {
    const session = this.sessions.get(id);
    if (!session) throw new Error('Native session not found');
    if (session.quarantined) throw new Error('Qoder CN session retired after cancellation');
    if (session.run) throw new ModelSwitchBusyError();
    if (
      session.snapshot.model?.id === model?.id &&
      session.snapshot.model?.reasoningEffort === model?.reasoningEffort
    )
      return;
    const allowedKinds = new Set(session.allowedKinds);
    const { model: previous, ...snapshot } = session.snapshot;
    try {
      await this.resume(id, { ...snapshot, ...(model && { model }) });
    } catch (error) {
      if (!this.sessions.has(id) && !this.disposed) {
        try {
          await super.resume(id, { ...snapshot, ...(previous && { model: previous }) });
          const restored = this.sessions.get(id);
          if (restored) {
            for (const kind of allowedKinds) restored.allowedKinds.add(kind);
          }
        } catch {
          // Preserve the original model switch failure when rollback also fails.
        }
      }
      throw error;
    }
  }
}
