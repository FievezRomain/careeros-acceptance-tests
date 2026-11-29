import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const service = new URL('../../services/communication-service/', import.meta.url);
const python = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const kind = process.argv[2] ?? 'drafts';
const scenarios = {
  drafts: 'message-drafts.py',
  delivery: 'approved-message-delivery.py',
  notifications: 'notification-preferences.py',
  channel: 'notification-channel.py',
};
if (!Object.hasOwn(scenarios, kind)) throw new Error('Unknown communication scenario');
const scenario = fileURLToPath(new URL('../tests/' + scenarios[kind], import.meta.url));
const result = spawnSync(fileURLToPath(new URL(python, service)), [scenario], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
