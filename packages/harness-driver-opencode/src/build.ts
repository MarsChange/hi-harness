import type { DriverPort } from '@hi-harness/harness-adapter/driver';
import type { HarnessConfiguration } from '@hi-harness/harness-driver-opencode/contract';
import { OpenCodeDriver } from './adapters/opencode.js';

import { OpenCodeAcpDriver } from './adapters/acp.js';

export function createDriver(options: HarnessConfiguration): DriverPort {
  return options.transport === 'acp' ? new OpenCodeAcpDriver(options) : new OpenCodeDriver(options);
}
export const modelProtocols = OpenCodeDriver.customModelProtocols;
