import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tools = path.join(root, 'tools');
const target = path.join(tools, 'platform-tools');
const adb = path.join(target, 'adb.exe');

if (fs.existsSync(adb)) {
  console.log('[adb] bundled platform-tools already present');
  process.exit(0);
}

const url = 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip';
const zip = path.join(os.tmpdir(), `platform-tools-${process.pid}.zip`);
console.log('[adb] downloading Android platform-tools...');
const response = await fetch(url);
if (!response.ok) throw new Error(`platform-tools download failed: HTTP ${response.status}`);
fs.writeFileSync(zip, Buffer.from(await response.arrayBuffer()));

fs.mkdirSync(tools, { recursive: true });
console.log('[adb] extracting...');
// Use the in-box bsdtar, not PowerShell: on current GitHub windows runners
// Expand-Archive loads PowerShell 7's Archive module (via PSModulePath),
// which calls an ExtractToDirectory overload that does not exist.
const windir = process.env.WINDIR ?? 'C:\\Windows';
const systemTar = path.join(windir, 'System32', 'tar.exe');
execFileSync(fs.existsSync(systemTar) ? systemTar : 'tar.exe', ['-xf', zip, '-C', tools], { stdio: 'inherit' });

if (!fs.existsSync(adb)) {
  throw new Error(`adb.exe was not found after extracting platform-tools: ${adb}`);
}
console.log(`[adb] ready: ${path.relative(root, adb)}`);
