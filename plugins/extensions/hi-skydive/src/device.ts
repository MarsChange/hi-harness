import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// The dev distribution and the compact Runtime each own one native resource directory.
export const nativeRoot = join(
  process.env.HH_DEV_HARNESS_RESOURCES ?? fileURLToPath(new URL('.', import.meta.url)),
  'hi-skydive',
);
export const bundle = join(nativeRoot, 'Hi-Skydive.app');
export const executable = join(bundle, 'Contents/MacOS/hi-skydive-driver');
export const device = join(nativeRoot, 'hi-skydive-device');
