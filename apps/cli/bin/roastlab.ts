#!/usr/bin/env node
import { once } from 'node:events';
import { run } from '../src/main.ts';

process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  // 下游（例如 head）提前關閉管線時安靜結束
  if (e.code === 'EPIPE') process.exit(0);
  throw e;
});

const code = await run(process.argv.slice(2), {
  stdin: process.stdin,
  stdout: async (s) => {
    if (!process.stdout.write(s)) await once(process.stdout, 'drain');
  },
  stderr: (s) => process.stderr.write(s),
});
process.exitCode = code;
