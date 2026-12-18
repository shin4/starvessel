const assert = require('node:assert/strict');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

const [, , workspace, version] = process.argv;
const send = (frame) => console.log(JSON.stringify(frame));
const pending = [];
let ready = false;
const input = createInterface({ input: process.stdin });

input.on('line', (line) => {
  const { id, command } = JSON.parse(line);
  assert(Number.isSafeInteger(id));
  if (!ready) {
    assert.deepEqual(command, { kind: 'hello', proto_version: 1, build_id: version });
    send({ id, ok: true, result: { proto_version: 1 } });
    ready = true;
    return;
  }

  pending.push({ id, command });
  if (pending.length === 1) {
    // Fill stdout while the client is sending a request larger than the stdin pipe.
    const delta = (chunk) => send({
      event: { kind: 'delta', sessionId: 's', delta: { kind: 'text_delta', entryId: 'e', chunk } },
    });
    delta('x'.repeat(262144));
    delta('星舟');
  }
  if (pending.length === 2) {
    assert.notEqual(pending[0].id, pending[1].id);
    assert.equal(pending.find(({ command }) => command.kind === 'search_sessions')
      .command.query, 'y\n'.repeat(131072));
    send({ assetScope: { workspace, blobsDir: null } });
    send({ event: { kind: 'loop_beat', sessionId: 's' } });
    for (const req of pending.reverse()) {
      if (req.command.kind === 'list_sessions') {
        send({ id: req.id, ok: true, result: { assetScope: { workspace: null } } });
      } else {
        send({ id: req.id, ok: false, error: { message: '搜索不可用' } });
      }
    }
  }
});

input.on('close', () => writeFileSync(join(workspace, 'closed'), ''));
