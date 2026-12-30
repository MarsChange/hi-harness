import {
  PluginInstallationChangedError,
  type JsonValue,
  type PluginView,
  type RequestContext,
  type ToolDefinition,
} from '@hi-harness/contracts';
import type {
  PluginHostContext,
  PluginLifecycle,
  PluginRegistration,
  StorageInterceptor,
} from './api.js';
import type { PackageState, PluginMetrics } from './package-management.js';
import type { Cleanup, Observer } from './plugin-lifecycle.js';
import type { PluginTrial } from './trial.js';

export type Settings = PackageState & {
  /** Older installations shared the manifest ID with their private records. */
  dataId?: string;
  schemaVersion?: number;
  version: string;
  enabled: boolean;
  config: Record<string, JsonValue>;
};
type Route = Parameters<PluginHostContext['http']['register']>[0];
export interface Instance {
  installationId: string;
  trial?: PluginTrial;
  temporary?: { name: string; cleanup: () => Promise<void> };
  metrics: PluginMetrics;
  activationId: string;
  registration: PluginRegistration;
  context: RequestContext;
  settings: Settings;
  state: PluginView['state'];
  error?: string;
  abort: AbortController;
  ideas: Map<string, Parameters<PluginHostContext['ideas']['register']>>;
  routes: Route[];
  tools: Array<{
    definition: ToolDefinition;
    handle: Parameters<PluginHostContext['tools']['register']>[1];
    available?: () => Promise<boolean>;
  }>;
  outputs: import('@hi-harness/contracts').OutputChannel[];
  prompts: Array<Parameters<PluginHostContext['prompts']['transform']>[0]>;
  storage: StorageInterceptor[];
  cleanups: Cleanup[];
  observers: Observer[];
  lifecycle?: PluginLifecycle;
  pending: Set<Promise<unknown>>;
}

// Commands run against the host's one assistant-local registry and mutation queue.
export interface InstanceLifecycle {
  entriesFor(context: RequestContext): Map<string, Instance>;
  available(): void;
  initialize(context: RequestContext): Promise<void>;
  mutate<T>(context: RequestContext, operation: () => Promise<T>): Promise<T>;
  stageUpdate<T>(context: RequestContext, operation: () => Promise<T>): Promise<T>;
  reserved(id: string): boolean;
  newInstance(
    context: RequestContext,
    registration: PluginRegistration,
    settings?: Settings,
  ): Instance;
  reviewed(context: RequestContext, id: string, expected?: string): Instance;
  activate(
    entry: Instance,
    persist: boolean,
    restoring?: boolean,
    allow?: readonly string[],
  ): Promise<void>;
  dispose(entry: Instance): Promise<void>;
  stopInstance(entry: Instance): Promise<void>;
  save(entry: Instance, settings: Settings, migrate?: boolean): Promise<void>;
  view(entry: Instance): PluginView;
}

export function checkInstallation(
  entry: Instance | undefined,
  expected: string | null | undefined,
) {
  if (expected !== undefined && expected !== (entry?.installationId ?? null))
    throw new PluginInstallationChangedError();
}
