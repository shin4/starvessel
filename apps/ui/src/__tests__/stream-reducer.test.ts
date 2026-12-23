import { describe, expect, it } from 'vitest';
import type { SessionEntry } from '../core/bindings';
import {
  applyStreamDelta,
  classifyClientError,
  computeTurnNumbers,
  findEnclosingUserTurnId,
  formatTokenDelta,
  getLatestNotes,
  isAbnormalDoneBeat,
  resolveBlobPath,
} from '../core/stream-reducer';

describe('sv-daemon live stream reducer & error classification (M3)', () => {
  it('upserts thought_delta + text_delta before commit_stream entry_added with zero duplication', () => {
    const base: SessionEntry[] = [
      { id: 'e_0001', parent: null, ts: 1, type: 'session_meta', title: '新会话' },
      { id: 'e_0002', parent: 'e_0001', ts: 2, type: 'user', text: '检查 auth.rs' },
    ];

    const s1 = applyStreamDelta(base, {
      kind: 'thought_delta',
      entryId: 'e_live01',
      chunk: '先检查锁粒度',
    });
    expect(s1.entries).toHaveLength(3);
    expect(s1.entries[2].thought?.summary).toBe('先检查锁粒度');
    expect(s1.activeStreamId).toBe('e_live01');

    const s2 = applyStreamDelta(s1.entries, {
      kind: 'text_delta',
      entryId: 'e_live01',
      chunk: '我已读取 ',
    });
    const s3 = applyStreamDelta(s2.entries, {
      kind: 'text_delta',
      entryId: 'e_live01',
      chunk: 'src/auth.rs。',
    });
    expect(s3.entries).toHaveLength(3);
    expect(s3.entries[2].synthetic).toBe(true);
    expect(s3.entries[2].text).toBe('我已读取 src/auth.rs。');

    // Real sv-daemon commit_stream emits durable entry_added with same ID
    const s4 = applyStreamDelta(s3.entries, {
      kind: 'entry_added',
      entry: {
        id: 'e_live01',
        parent: 'e_0002',
        ts: 10,
        type: 'assistant',
        text: '我已读取 src/auth.rs。',
        thought: { summary: '先检查锁粒度' },
        usage: { in: 120, out: 18 },
      },
    });
    expect(s4.entries).toHaveLength(3);
    expect(s4.entries[2].synthetic).toBeUndefined();
    expect(s4.entries[2].usage?.out).toBe(18);

    // Reconnect replay of the same entry_added must stay idempotent
    const s5 = applyStreamDelta(s4.entries, {
      kind: 'entry_added',
      entry: s4.entries[2],
    });
    expect(s5.entries).toHaveLength(3);

    const s6 = applyStreamDelta(s5.entries, { kind: 'stream_done', entryId: 'e_live01' });
    expect(s6.activeStreamId).toBeNull();
  });

  it('clears activeStreamId and drops synthetic text when exec text_delta commits as durable tool_result without stream_done', () => {
    const base: SessionEntry[] = [
      { id: 'e_0001', parent: null, ts: 1, type: 'session_meta' },
      { id: 'e_0002', parent: 'e_0001', ts: 2, type: 'user', text: '运行单测' },
    ];

    const streaming = applyStreamDelta(base, {
      kind: 'text_delta',
      entryId: 'e_exec01',
      chunk: 'running 8 tests...\n',
    });
    expect(streaming.entries).toHaveLength(3);
    expect(streaming.entries[2].synthetic).toBe(true);
    expect(streaming.activeStreamId).toBe('e_exec01');

    // Real sv-daemon `runs.rs:443` commits `tool_result` with output/summary and NO `text` and NO `stream_done`
    const committed = applyStreamDelta(streaming.entries, {
      kind: 'entry_added',
      entry: {
        id: 'e_exec01',
        parent: 'e_0002',
        ts: 5,
        type: 'tool_result',
        tool_name: 'exec',
        ok: true,
        summary: 'exit 0',
        output: 'running 8 tests...\nok',
      },
    });
    expect(committed.entries).toHaveLength(3);
    expect(committed.entries[2].synthetic).toBeUndefined();
    expect(committed.activeStreamId).toBeNull();
    expect(committed.entries[2].type).toBe('tool_result');
    expect(committed.entries[2].text).toBeUndefined();
    expect(committed.entries[2].output).toBe('running 8 tests...\nok');
  });

  it('replaces synthetic e_peer_<trackId> card in place when durable peer entry_added arrives with fresh 8-hex id', () => {
    const base: SessionEntry[] = [
      { id: 'e_0001', parent: null, ts: 1, type: 'session_meta' },
      { id: 'e_0002', parent: 'e_0001', ts: 2, type: 'user', turn_index: 1, text: '交给 @Codex' },
      {
        id: 'e_peer_trk_01',
        synthetic: true,
        parent: 'e_0002',
        ts: 3,
        type: 'assistant',
        turn_index: 1,
        text: '已派发外部协作者 Codex：',
        peer_track: {
          trackId: 'trk_01',
          peerId: 'codex-cli',
          peerName: 'Codex',
          status: 'running',
          elapsedSecs: 4,
          handoffSummary: '重构支付路由',
          handoffDir: './server',
          progressText: '进行中',
          filesTouched: 1,
          filesPlanned: 2,
          usage: { kind: 'unknown' },
          logs: [],
        },
      },
    ];

    const durable = applyStreamDelta(base, {
      kind: 'entry_added',
      entry: {
        id: 'e_9a8b7c6d',
        parent: 'e_0002',
        ts: 12,
        type: 'assistant',
        text: '已完成支付路由重构',
        peer_track: {
          trackId: 'trk_01',
          peerId: 'codex-cli',
          peerName: 'Codex',
          status: 'done',
          elapsedSecs: 12,
          handoffSummary: '重构支付路由',
          handoffDir: './server',
          progressText: '已完成',
          filesTouched: 2,
          filesPlanned: 2,
          usage: { kind: 'unknown' },
          logs: ['done'],
        },
      },
    });

    expect(durable.entries).toHaveLength(3);
    expect(durable.entries[2].synthetic).toBeUndefined();
    expect(durable.entries[2].id).toBe('e_9a8b7c6d');
    expect(durable.entries[2].peer_track?.status).toBe('done');
    expect(durable.entries[2].turn_index).toBe(1);
  });

  it('picks latest notes with items and ignores fork marker notes without items', () => {
    const entries: SessionEntry[] = [
      { id: 'e_1', parent: null, ts: 1, type: 'notes', items: ['旧约束'] },
      { id: 'e_2', parent: 'e_1', ts: 2, type: 'notes', items: ['不引入新 crate', '保持错误码'] },
      { id: 'e_3', parent: 'e_2', ts: 3, type: 'notes', branch_label: '对话已分叉，磁盘文件保持原样' },
    ];
    expect(getLatestNotes(entries)).toEqual(['不引入新 crate', '保持错误码']);
  });

  it('derives sequential turn numbers and resolves enclosing user turn ID for undoTurn', () => {
    const entries: SessionEntry[] = [
      { id: 'e_meta', parent: null, ts: 1, type: 'session_meta' },
      { id: 'e_u1', parent: 'e_meta', ts: 2, type: 'user', text: '第一轮' },
      { id: 'e_a1', parent: 'e_u1', ts: 3, type: 'assistant', text: '处理中' },
      { id: 'e_t1', parent: 'e_a1', ts: 4, type: 'tool_result', tool_name: 'edit', ok: true },
      { id: 'e_u2', parent: 'e_t1', ts: 5, type: 'user', text: '第二轮' },
    ];
    const nums = computeTurnNumbers(entries);
    expect(nums.get('e_u1')).toBe(1);
    expect(nums.get('e_a1')).toBe(1);
    expect(nums.get('e_t1')).toBe(1);
    expect(nums.get('e_u2')).toBe(2);

    expect(findEnclosingUserTurnId(entries, 'e_t1')).toBe('e_u1');
    expect(findEnclosingUserTurnId(entries, 'e_a1')).toBe('e_u1');
    expect(findEnclosingUserTurnId(entries, 'e_u2')).toBe('e_u2');
  });

  it('formats negative compaction token deltas, resolves session .blobs paths, and detects abnormal done beats', () => {
    expect(formatTokenDelta(-4500)).toBe('-4.5k');
    expect(formatTokenDelta(-250)).toBe('-250');
    expect(formatTokenDelta(1900)).toBe('+1.9k');
    expect(formatTokenDelta(100)).toBe('+100');

    expect(resolveBlobPath('~/.starvessel/sessions/2026-12-18_7f3a9c.jsonl', 'blobs/a91c.txt')).toBe(
      '~/.starvessel/sessions/2026-12-18_7f3a9c.blobs/a91c.txt',
    );
    expect(resolveBlobPath('/tmp/s.jsonl', '/abs/path/out.txt')).toBe('/abs/path/out.txt');

    // Normal completion & cancellation are NOT errors
    expect(
      isAbnormalDoneBeat({ turnIndex: 1, stepIndex: 1, stage: 'next', state: 'done', headline: '已结束' }),
    ).toBe(false);
    expect(
      isAbnormalDoneBeat({
        turnIndex: 1,
        stepIndex: 1,
        stage: 'next',
        state: 'done',
        headline: '已结束',
        rationale: '已取消',
      }),
    ).toBe(false);
    // StopReason::Error / ContextOverflow / Stuck with headline "已结束" MUST be surfaced
    expect(
      isAbnormalDoneBeat({
        turnIndex: 1,
        stepIndex: 1,
        stage: 'next',
        state: 'done',
        headline: '已结束',
        rationale: '上下文超出上限',
      }),
    ).toBe(true);
    expect(
      isAbnormalDoneBeat({
        turnIndex: 1,
        stepIndex: 0,
        stage: 'next',
        state: 'done',
        headline: '运行失败',
        rationale: '模型服务主机或端口已变化，请重新授权',
      }),
    ).toBe(true);
  });

  it('classifies real sv-daemon errors into actionable Chinese recovery kinds', () => {
    expect(classifyClientError('模型服务主机或端口已变化，请重新授权').kind).toBe('host_mismatch');
    expect(classifyClientError('密钥未配置或无法访问钥匙串').kind).toBe('keychain');
    expect(classifyClientError('星舟服务未连接').kind).toBe('offline');
    expect(classifyClientError('会话仍在运行').kind).toBe('busy');
  });
});
