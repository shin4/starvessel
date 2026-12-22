#!/usr/bin/env node
// A daemon with one run in progress, which settles only some time after it is cancelled.
// It dies without a reply when told to crash.
const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');

const log = process.env.SV_QUIT_LOG;
let active = true;
const input = createInterface({ input: process.stdin });

input.on('line', (line) => {
  const { id, command } = JSON.parse(line);
  let result = null;
  if (command.kind === 'crash') process.kill(process.pid, 'SIGKILL');
  if (command.kind === 'hello') result = { proto_version: 1 };
  if (command.kind === 'list_sessions') {
    result = [{ id: 'busy', active }, { id: 'idle', active: false }];
  }
  if (command.kind === 'cancel_run') {
    appendFileSync(log, `cancel ${command.session_id}\n`);
    setTimeout(() => {
      active = false;
      appendFileSync(log, 'settled\n');
    }, 300);
  }
  console.log(JSON.stringify({ id, ok: true, result }));
});

input.on('close', () => {
  appendFileSync(log, 'closed\n');
  process.exit();
});
