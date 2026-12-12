#!/usr/bin/env node
// Test-only stdio tee: forwards to the real dsh while recording both directions.
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const [exe, inLog, outLog, ...args] = process.argv.slice(2);
const child = spawn(exe, args, { stdio: ['pipe', 'pipe', 'inherit'], env: process.env });
process.stdin.on('data', (chunk) => { appendFileSync(inLog, chunk); child.stdin.write(chunk); });
process.stdin.on('end', () => child.stdin.end());
child.stdout.on('data', (chunk) => { appendFileSync(outLog, chunk); process.stdout.write(chunk); });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
