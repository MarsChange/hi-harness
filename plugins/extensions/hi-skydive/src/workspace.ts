import { fileURLToPath } from 'node:url';

export const bundled = true;

// Only the local development Runtime exposes a build target. Packed trials omit this entry.
export const builder = process.env.HH_DEV_HARNESS_RESOURCES
  ? fileURLToPath(new URL('../driver/build.mjs', import.meta.url))
  : undefined;
