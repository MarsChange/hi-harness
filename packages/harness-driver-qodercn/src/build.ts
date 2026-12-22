import type { DriverPort } from '@hi-harness/harness-adapter/driver';
import type { HarnessConfiguration } from './contract.js';
import { QoderCnDriver } from './index.js';

export function createDriver(options: HarnessConfiguration): DriverPort {
  return new QoderCnDriver(options);
}
export const modelProtocols = [] as const;
