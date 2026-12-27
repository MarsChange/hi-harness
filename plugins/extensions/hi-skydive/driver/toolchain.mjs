import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

// Official xz component digests from dist/channel-rust-1.97.1.toml.
// Install into this checkout only. No rustup, shell profile changes or sudo.
const version = '1.97.1';
const components = {
  arm64: {
    rustc: '6076cad38ccabaa24325f26a74080a363a2633a9cd34c473a8977255d8a593cb',
    'rust-std': 'a4895f5c6995e83cab8687e46b14324592398049def71ce75ca308c981cf200d',
    cargo: '2d84a74e9558192a7de674aca6aa3ab7464bed2df97e0377156ddb7e09a0fd7a',
  },
  x64: {
    rustc: '3c38289f319bf02fa1c8149ce3e00f261e4efd14813a99f7f7ae4f180c7d1173',
    'rust-std': '0fa78653023be5bdfeb419edc82e3b1346ccaa23eaa036491cce084101c741dd',
    cargo: '1bd1029b579d0563ca851ebd095914871535bfd1978a123eeaa03107e89b0e03',
  },
};

export function triple(arch) {
  if (!Object.hasOwn(components, arch)) throw Error('Unsupported Mac architecture');
  return (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-apple-darwin';
}

async function install(cache, prefix, name, arch) {
  const component = name + '-' + version + '-' + triple(arch);
  const work = await mkdtemp(join(cache, 'install-'));
  const file = join(work, 'component.tar.xz');
  try {
    console.info('Preparing ' + component);
    execFileSync(
      '/usr/bin/curl',
      [
        '-q',
        '-fsSL',
        '--proto',
        '=https',
        '--proto-redir',
        '=https',
        '--retry',
        '2',
        '--max-time',
        '360',
        '-o',
        file,
        'https://static.rust-lang.org/dist/2026-07-16/' + component + '.tar.xz',
      ],
      { stdio: 'inherit' },
    );
    if (
      createHash('sha256')
        .update(await readFile(file))
        .digest('hex') !== components[arch][name]
    )
      throw Error('Rust component checksum mismatch');
    execFileSync('/usr/bin/tar', ['-xf', file, '-C', work]);
    execFileSync(
      join(work, component, 'install.sh'),
      ['--prefix=' + prefix, '--disable-ldconfig'],
      { stdio: 'inherit' },
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function toolchain(cache, architectures) {
  const prefix = join(cache, 'rust-' + version + '-' + process.arch);
  if (!existsSync(join(prefix, 'bin/cargo'))) {
    await mkdir(cache, { recursive: true });
    const staging = await mkdtemp(join(cache, 'rust-'));
    try {
      for (const name of ['rustc', 'rust-std', 'cargo'])
        await install(cache, staging, name, process.arch);
      await rename(staging, prefix);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  for (const arch of architectures)
    if (!existsSync(join(prefix, 'lib/rustlib', triple(arch), 'lib')))
      await install(cache, prefix, 'rust-std', arch);
  return join(prefix, 'bin');
}
