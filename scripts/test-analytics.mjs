import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const service = new URL('../../services/analytics-service/', import.meta.url);
const python = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const scenario = fileURLToPath(new URL('../tests/analytics-ingestion.py', import.meta.url));
const result = spawnSync(fileURLToPath(new URL(python, service)), [scenario, ...process.argv.slice(2)], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
