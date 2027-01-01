import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolchain, triple } from './toolchain.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const cache = resolve(here, '../../../../.runtime/hi-skydive');
const source = join(cache, 'source');
const rust = join(source, 'libs/cua-driver/rust');
const entry = join(rust, 'crates/cua-driver/src');
const revision = 'c0d4b49c851fc27859d9ecf39e6e3782900fb264';
const tag = 'cua-driver-rs-v0.86.0';
const git = (args, cwd = source) =>
  execFileSync('/usr/bin/git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();

async function prepareSource() {
  const patch = join(here, 'entry.patch');
  const nativeClick = join(here, 'native-click.patch');
  if (!existsSync(source)) {
    const staging = await mkdtemp(join(cache, 'checkout-'));
    try {
      git(
        [
          'clone',
          '-q',
          '--depth=1',
          '--filter=blob:none',
          '--sparse',
          '-b',
          tag,
          'https://github.com/trycua/cua.git',
          '.',
        ],
        staging,
      );
      if (git(['rev-parse', 'HEAD'], staging) !== revision)
        throw Error('Unexpected driver source revision');
      git(
        [
          'sparse-checkout',
          'set',
          'libs/cua-driver',
          'libs/cua/crates/cua-agent-setup',
          'libs/cua/crates/cua-home',
          'libs/cua/crates/cua-telemetry',
          'libs/cua/crates/cua-teleport/src/ux',
          'libs/cua/skills',
          'libs/images',
        ],
        staging,
      );
      await rename(staging, source);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  if (git(['rev-parse', 'HEAD']) !== revision)
    throw Error('Driver checkout does not match the pinned revision');
  const main = 'libs/cua-driver/rust/crates/cua-driver/src/main.rs';
  const diff = (...paths) =>
    git([
      '-c',
      'diff.suppressBlankEmpty=true',
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--abbrev=7',
      '-U3',
      'HEAD',
      '--',
      ...paths,
    ]);
  const entryPatch = (await readFile(patch, 'utf8')).trim();
  const expected = (await readFile(nativeClick, 'utf8')).trim();
  const other = () => diff('.', ':(exclude)' + main);
  const previous = other();
  const entryDiff = diff(main);
  // Migrate only known revisions of native-click.patch. Never restore an
  // arbitrary working tree or silently accept local changes to the driver.
  const legacy = [
    'ae02bf301e89099c65e2683da4b8f45dd889efdd240cc03c085e7427ae5e6695',
    'ae670e97eb017386eee7739c09f057d0c0f478c57347965beb759ed4dd09d549',
  ].includes(
    createHash('sha256')
      .update(previous + '\n')
      .digest('hex'),
  );
  if ((entryDiff && entryDiff !== entryPatch) || (previous && previous !== expected && !legacy))
    throw Error(
      'Unexpected changes in cached driver checkout. Keep local changes in driver/ instead.',
    );
  if (legacy)
    execFileSync('/usr/bin/git', ['apply', '--reverse', '-'], {
      cwd: source,
      input: previous + '\n',
    });
  if (!entryDiff) git(['apply', patch]);
  if (!previous || legacy) git(['apply', nativeClick]);
  if (diff(main) !== entryPatch || other() !== expected) throw Error('Driver patch mismatch');
  const local = join(here, 'hi_skydive.rs');
  const output = join(entry, 'hi_skydive.rs');
  if (!existsSync(output) || !(await readFile(output)).equals(await readFile(local)))
    await copyFile(local, output);
}

const bundle = 'Hi-Skydive.app';
const binaries = ['hi-skydive-driver', 'hi-skydive-device'];
function validCode(file, identifier) {
  if (!existsSync(file)) return false;
  try {
    execFileSync(
      '/usr/bin/codesign',
      ['--verify', '--deep', '--strict', '-R', '=identifier "' + identifier + '"', file],
      {
        stdio: 'ignore',
      },
    );
    return true;
  } catch {
    return false;
  }
}
// A UI-only change must not invalidate the user's consent to the driver.
// This also lets existing development installs keep their sealed 0.1.0 app
// while the updated UI helper runs alongside it.
async function sameDriver(installed, built) {
  if (!validCode(installed, 'dev.hh.hi-skydive')) return false;
  const plist = (root) => readFile(join(root, 'Contents/Info.plist'));
  if (!(await plist(installed)).equals(await plist(built))) return false;
  const slices = (root) =>
    execFileSync('/usr/bin/dwarfdump', ['--uuid', join(root, 'Contents/MacOS', binaries[0])], {
      encoding: 'utf8',
    }).match(/UUID: [A-Fa-f0-9-]+ \([^)]+\)/g);
  const previous = slices(installed);
  return !!previous?.length && previous.join() === slices(built)?.join();
}
async function build(output, universal) {
  if (process.platform !== 'darwin') throw Error('Hi-Skydive requires macOS');
  const architectures = universal ? ['arm64', 'x64'] : [process.arch];
  const device = [
    'main',
    'Device',
    'AgentCursor',
    'CursorTarget',
    'Vision',
    'WindowSelection',
    'Protected',
  ].map((name) => resolve(here, '../native/' + name + '.swift'));
  const inputs = [
    'build.mjs',
    'toolchain.mjs',
    'entry.patch',
    'native-click.patch',
    'hi_skydive.rs',
    'macos/swift',
    'macos/Surface.swift',
    'macos/Info.plist',
  ].map((p) => join(here, p));
  const hash = createHash('sha256').update(architectures.join(','));
  for (const file of [...inputs, ...device]) hash.update(await readFile(file));
  const fingerprint = hash.digest('hex');
  const marker = join(output, 'build.sha256');
  if (
    existsSync(marker) &&
    (await readFile(marker, 'utf8')) === fingerprint &&
    validCode(join(output, bundle), 'dev.hh.hi-skydive') &&
    validCode(join(output, binaries[1]), 'dev.hh.hi-skydive-device') &&
    ['LICENSE.md', 'THIRD_PARTY_NOTICES.md'].every((name) => existsSync(join(output, name)))
  )
    return;
  await mkdir(cache, { recursive: true, mode: 0o700 });
  await prepareSource();
  const bin = await toolchain(cache, architectures);
  const env = {
    ...process.env,
    PATH: [join(here, 'macos'), bin, process.env.PATH].join(':'),
    CARGO_HOME: join(cache, 'cargo'),
    CARGO_TARGET_DIR: join(cache, 'target'),
    CARGO_PROFILE_RELEASE_LTO: 'off',
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS: '16',
    MACOSX_DEPLOYMENT_TARGET: '14.0',
    CUA_DRIVER_GIT_SHA: revision,
  };
  const run = (file, args) => execFileSync(file, args, { cwd: rust, env, stdio: 'inherit' });
  await mkdir(output, { recursive: true });
  const stage = await mkdtemp(join(output, '.build-'));
  try {
    const slices = [[], []];
    const surfaceSources = [
      join(here, 'macos/Surface.swift'),
      resolve(here, '../native/Protected.swift'),
    ];
    const surfaceHash = createHash('sha256');
    for (const file of surfaceSources) surfaceHash.update(await readFile(file));
    const surfaceVersion = surfaceHash.digest('hex');
    for (const arch of architectures) {
      const target = triple(arch);
      const cross = arch !== process.arch;
      const surface = join(cache, 'surface-' + arch + '-' + surfaceVersion + '.o');
      run('/usr/bin/swiftc', [
        '-O',
        '-target',
        target.replace('-darwin', '-macos14.0').replace('aarch64', 'arm64'),
        '-parse-as-library',
        '-whole-module-optimization',
        '-emit-object',
        ...surfaceSources,
        '-o',
        surface,
      ]);
      run(join(bin, 'cargo'), [
        'rustc',
        '--locked',
        '--release',
        '-j',
        '6',
        '-p',
        'cua-driver',
        '--bin',
        'cua-driver',
        ...(cross ? ['--target', target] : []),
        '--',
        '-C',
        'link-arg=' + surface,
        '-C',
        'link-arg=-L/usr/lib/swift',
      ]);
      slices[0].push(join(env.CARGO_TARGET_DIR, cross ? target : '', 'release', 'cua-driver'));
      const helper = join(stage, 'device-' + arch);
      run('/usr/bin/swiftc', [
        '-O',
        '-target',
        target.replace('-darwin', '-macos14.0').replace('aarch64', 'arm64'),
        ...device,
        '-o',
        helper,
      ]);
      slices[1].push(helper);
    }
    const app = join(stage, bundle);
    const macos = join(app, 'Contents/MacOS');
    await mkdir(macos, { recursive: true });
    await copyFile(join(here, 'macos/Info.plist'), join(app, 'Contents/Info.plist'));
    for (const [i, name] of binaries.entries()) {
      const file = join(i === 0 ? macos : stage, name);
      if (universal) run('/usr/bin/lipo', ['-create', ...slices[i], '-output', file]);
      else await copyFile(slices[i][0], file);
      run('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'dev.hh.' + name, file]);
      run('/usr/bin/codesign', ['--verify', '--strict', file]);
    }
    run('/usr/bin/codesign', ['--force', '--sign', '-', app]);
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    await copyFile(join(source, 'LICENSE.md'), join(stage, 'LICENSE.md'));
    await copyFile(join(rust, 'THIRD_PARTY_NOTICES.md'), join(stage, 'THIRD_PARTY_NOTICES.md'));
    await writeFile(join(stage, 'build.sha256'), fingerprint);
    const previous = join(stage, 'previous.app');
    const target = join(output, bundle);
    if (!(await sameDriver(target, app))) {
      if (existsSync(target)) await rename(target, previous);
      try {
        await rename(app, target);
      } catch (error) {
        if (existsSync(previous)) await rename(previous, target);
        throw error;
      }
    }
    for (const item of [binaries[1], 'LICENSE.md', 'THIRD_PARTY_NOTICES.md', 'build.sha256'])
      await rename(join(stage, item), join(output, item));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

const dest = process.argv[2] ?? resolve(here, '../dist/hi-skydive');
await build(resolve(dest), process.argv[3] === '--universal');
