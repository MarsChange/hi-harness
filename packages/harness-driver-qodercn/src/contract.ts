import type { AcpSessionDriverOptions } from '@hi-harness/harness-adapter/driver-acp';

export interface QoderCnOptions extends AcpSessionDriverOptions {
  /** Installation checks only initialize ACP, before the user has signed in. */
  probeOnly?: boolean;
}
export type HarnessConfiguration = QoderCnOptions;
export interface PluginOptions {}
export interface PluginResults {}
