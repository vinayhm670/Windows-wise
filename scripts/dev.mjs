import { spawn } from 'node:child_process';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '..');
const tsxBin = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');

function launch(name, scriptPath, args) {
  const child = spawn(process.execPath, [scriptPath, ...args], {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const prefixWrite = (stream, data) => {
    const text = data.toString();
    for (const line of text.split(/\r?\n/)) {
      if (line.length > 0) {
        stream.write(`[${name}] ${line}\n`);
      }
    }
  };

  child.stdout?.on('data', (d) => prefixWrite(process.stdout, d));
  child.stderr?.on('data', (d) => prefixWrite(process.stderr, d));
  child.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });
  return child;
}

const serverProc = launch('server', tsxBin, ['watch', 'server/index.ts', '--port', '3001', '--dev']);
const clientProc = launch('client', viteBin, ['--host', '::', '--port', '3000']);

function shutdown() {
  serverProc.kill();
  clientProc.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
