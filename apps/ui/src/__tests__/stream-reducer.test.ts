import { describe, expect, it } from 'vitest';
import type { SessionEntry } from '../core/bindings';
import {
  applyStreamDelta,
  emptySession,
  sessionReducer,
  classifyClientError,
  indexTurns,
  formatTokenDelta,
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

  it('keeps distinct historical entries even if an old track ID is reused', () => {
    const entry: SessionEntry = {
      id: 'e_00000001', parent: null, ts: 1, type: 'assistant',
      peer_track: {
        trackId: 'shared', peerId: 'legacy', peerName: 'Legacy', status: 'done', elapsedSecs: 1,
        handoffSummary: '', handoffDir: '.', progressText: '', filesTouched: 0, filesPlanned: 0,
        usage: { kind: 'unknown' }, logs: [],
      },
    };
    const next = { ...entry, id: 'e_00000002', parent: entry.id, ts: 2 };
    const delta = { kind: 'entry_added' as const, entry: next };
    const result = applyStreamDelta([entry], delta);
    expect(result.entries).toHaveLength(2);
    expect(applyStreamDelta(result.entries, delta).entries).toHaveLength(2);
  });

  it('picks latest notes with items and ignores fork marker notes without items', () => {
    const entries: SessionEntry[] = [
      { id: 'e_1', parent: null, ts: 1, type: 'notes', items: ['旧约束'] },
      { id: 'e_2', parent: 'e_1', ts: 2, type: 'notes', items: ['不引入新 crate', '保持错误码'] },
      { id: 'e_3', parent: 'e_2', ts: 3, type: 'notes', branch_label: '对话已分叉，磁盘文件保持原样' },
    ];
    expect(indexTurns(entries).current.notes).toEqual(['不引入新 crate', '保持错误码']);
  });

  it('derives sequential turn numbers and resolves enclosing user turn ID for undoTurn', () => {
    const entries: SessionEntry[] = [
      { id: 'e_meta', parent: null, ts: 1, type: 'session_meta' },
      { id: 'e_u1', parent: 'e_meta', ts: 2, type: 'user', text: '第一轮' },
      { id: 'e_a1', parent: 'e_u1', ts: 3, type: 'assistant', text: '处理中' },
      { id: 'e_t1', parent: 'e_a1', ts: 4, type: 'tool_result', tool_name: 'edit', ok: true },
      { id: 'e_u2', parent: 'e_t1', ts: 5, type: 'user', text: '第二轮' },
    ];
    const { nodes, total } = indexTurns(entries);
    expect(total).toBe(2);
    expect(nodes.get('e_u1')?.number).toBe(1);
    expect(nodes.get('e_a1')?.number).toBe(1);
    expect(nodes.get('e_t1')?.number).toBe(1);
    expect(nodes.get('e_u2')?.number).toBe(2);

    expect(nodes.get('e_t1')?.user?.id).toBe('e_u1');
    expect(nodes.get('e_a1')?.user?.id).toBe('e_u1');
    expect(nodes.get('e_u2')?.user?.id).toBe('e_u2');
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

describe('session events and branch ownership', () => {
  it('follows real parents despite old iteration numbers and limits undo to restored paths on that turn', () => {
    const changes = ['a', 'b'].map((path) => ({ path, source: 'starvessel' as const, added: 1, removed: 0 }));
    const entries: SessionEntry[] = [
      { id: 'one', parent: null, ts: 1, type: 'user' },
      { id: 'first', parent: 'one', ts: 2, type: 'assistant', turn_index: 2, changes },
      { id: 'two', parent: 'first', ts: 3, type: 'user' },
      { id: 'second', parent: 'two', ts: 4, type: 'tool_result', turn_index: 1, changes },
      { id: 'old', parent: 'second', ts: 5, type: 'notes', items: ['old'] },
      { id: 'fork', parent: 'first', ts: 6, type: 'notes', branch_label: 'B' },
      { id: 'nested', parent: 'fork', ts: 7, type: 'notes', branch_label: 'C' },
    ];
    const { current, nodes, branches } = indexTurns(entries);
    expect(current).toMatchObject({ number: 1, depth: 2, notes: [], user: { id: 'one' } });
    expect(nodes.get('second')?.user?.id).toBe('two');
    expect(branches.map(({ entry }) => entry.id)).toEqual(['one', 'two', 'fork', 'nested']);
    const state = sessionReducer({ ...emptySession, id: 's', entries }, {
      kind: 'undo', sessionId: 's', userId: 'two', report: { restoredFiles: ['a'], skippedExternal: [] },
    });
    expect(state.entries[1]).toEqual(entries[1]);
    expect(state.entries[3].changes?.map((c) => c.reverted)).toEqual([true, undefined]);
  });

  it('keeps the durable reply after a note saved while it was streaming', () => {
    const user: SessionEntry = { id: 'u', type: 'user', ts: 1, parent: null };
    const live = applyStreamDelta([user], { kind: 'text_delta', entryId: 'a', chunk: 'first' });
    const note: SessionEntry = { id: 'n', type: 'notes', ts: 2, parent: 'u', items: ['keep'] };
    const reply: SessionEntry = { id: 'a', type: 'assistant', ts: 3, parent: 'n', text: 'full' };
    const saved = applyStreamDelta(live.entries, { kind: 'entry_added', entry: note });
    const final = applyStreamDelta(saved.entries, { kind: 'entry_added', entry: reply });
    expect(final.entries).toEqual([user, note, reply]);
    expect(indexTurns(final.entries).current).toMatchObject({ user, notes: ['keep'] });
  });

  it('ignores stale decisions, foreign sessions and late stream events', () => {
    const sessionId = 's';
    const req = { id: 'new', sessionId, toolName: 'exec', title: '', argsJson: '{}',
      commandOrPath: 'cargo check', reason: '', trustMode: 'ask' as const };
    const paused = sessionReducer({ ...emptySession, id: sessionId }, { kind: 'confirm_needed', sessionId, req });
    expect(sessionReducer(paused, { kind: 'decision', id: 'old', error: 'late' })).toBe(paused);
    const delta = { kind: 'text_delta' as const, entryId: 'a', chunk: 'answer' };
    expect(sessionReducer(paused, { kind: 'delta', sessionId: 'other', delta })).toBe(paused);
    const live = sessionReducer(paused, { kind: 'delta', sessionId, delta });
    expect(sessionReducer(live, { kind: 'delta', sessionId,
      delta: { kind: 'stream_done', entryId: 'old', tokensGenerated: 1 } })).toBe(live);
    const committed = sessionReducer(live, { kind: 'delta', sessionId, delta: { kind: 'entry_added',
      entry: { id: 'a', parent: null, ts: 1, type: 'assistant', text: 'answer' } } });
    expect(sessionReducer(committed, { kind: 'delta', sessionId, delta }).entries).toEqual(committed.entries);
    const done = sessionReducer(committed, { kind: 'loop_beat', sessionId,
      beat: { state: 'done', stage: 'next', stepIndex: 1, turnIndex: 1, headline: '' } });
    expect(done.pendingConfirm).toBeNull();
    expect(done.streamingEntryId).toBeNull();
  });
});
