import { mkdirSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const cache = resolve(root, 'work/swift-module-cache');
const binary = resolve(root, 'work/model-panel-checks');
const source = resolve(root, 'native/ModelSettings');
const files = readdirSync(source).filter(name => name.endsWith('.swift')).sort().map(name => resolve(source, name));
mkdirSync(cache, { recursive: true });
for (const [command, args] of [
  ['/usr/bin/swiftc', ['-swift-version', '5', '-target', (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macos14.0',
    '-module-cache-path', cache, ...files, 'native/Security.swift', 'tests/NativeModelSettingsChecks.swift', '-o', binary]],
  [binary, []],
]) {
  const run = spawnSync(command, args, { cwd: root, stdio: 'inherit', timeout: 120000 });
  if (run.status !== 0) process.exit(run.status || 1);
}
