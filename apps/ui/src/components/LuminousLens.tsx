import { useMemo, useState, type FormEvent } from 'react';
import { GitBranch, Maximize2, Minimize2, Play, Plus, Square, X } from 'lucide-react';
import type {
  ConfirmRequest,
  ContextSnapshot,
  LoopBeat,
  Rule,
  RuleActionKind,
  RuleSlot,
  SessionEntry,
  SessionSummary,
} from '../core/client';
import { computeTurnNumbers } from '../core/stream-reducer';
import { FullscreenLensBody, type BranchNodeItem } from './FullscreenLensBody';
import { LoopKineticStage, useKineticPlayback } from './LoopKineticStage';
import { StarVesselMark } from './StarVesselMark';
import { handleTabListKeyDown } from './tablist-keys';

export type LensTab = 'context' | 'branches' | 'rules';

export interface LuminousLensProps {
  session: SessionSummary;
  entries: SessionEntry[];
  beat: LoopBeat;
  context: ContextSnapshot;
  rules: Rule[];
  selectedTurnIndex: number;
  isRunning?: boolean;
  pendingConfirm?: ConfirmRequest | null;
  expanded?: boolean;
  macOverlay?: boolean;
  activeTab: LensTab;
  onChangeTab: (tab: LensTab) => void;
  onToggleExpand?: () => void;
  onSelectTurn?: (turnIndex: number) => void;
  onClose: () => void;
  onRevealJsonl: () => void;
  onRevealPath?: (path: string) => void;
  onUpdateNotes?: (notes: string[]) => void;
  onForkCurrent: () => void;
  onForkFromEntry?: (entryId: string) => void;
  onJumpToEntry: (entry: SessionEntry) => void;
  onSaveRule: (rule: Rule) => void;
}

const SLOT_LABELS: Record<RuleSlot, string> = {
  before_prompt: '01 发给模型前',
  before_tool: '02 调工具前',
  after_tool: '03 调工具后',
  on_stuck: '04 反复卡住时',
  before_stop: '05 交付收尾前',
};

/** Frozen 5 Slot × Action matrix from docs/blueprint.md §3.3 */
const ALLOWED_ACTIONS_BY_SLOT: Record<RuleSlot, { value: RuleActionKind; label: string }[]> = {
  before_prompt: [{ value: 'add_context', label: '追加上下文提醒 (add_context)' }],
  before_tool: [
    { value: 'ask', label: '先问我再执行 (ask)' },
    { value: 'skip', label: '跳过工具调用 (skip)' },
    { value: 'allow', label: '全局自动放行 (allow · 仅全局)' },
    { value: 'edit_args', label: '修改参数重验 (edit_args)' },
  ],
  after_tool: [
    { value: 'add_hint', label: '追加提醒 (add_hint)' },
    { value: 'run', label: '确定性静态命令 (run · argv)' },
  ],
  on_stuck: [
    { value: 'continue_with_hint', label: '提醒换思路继续 (continue_with_hint)' },
    { value: 'pause', label: '暂停等待点拨 (pause)' },
  ],
  before_stop: [
    { value: 'continue_with_hint', label: '收尾前自检提醒 (continue_with_hint)' },
    { value: 'run', label: '确定性静态校验 (run · argv)' },
    { value: 'pause', label: '交付前暂停确认 (pause)' },
  ],
};

function buildBranchTree(entries: SessionEntry[]): BranchNodeItem[] {
  const turnNumbers = computeTurnNumbers(entries);
  const relevant = entries.filter(
    (e) => e.type === 'user' || (e.type === 'notes' && Boolean(e.branch_label)),
  );
  const seenParents = new Set<string>();
  return relevant.map((entry) => {
    const isForkChild =
      Boolean(entry.branch_label) || (entry.parent !== null && seenParents.has(entry.parent));
    if (entry.parent) seenParents.add(entry.parent);
    return {
      entry,
      turnNumber: turnNumbers.get(entry.id) ?? entry.turn_index ?? 0,
      depth: isForkChild ? 1 : 0,
      isForkChild,
    };
  });
}

export function LuminousLens({
  session,
  entries,
  beat,
  context,
  rules,
  selectedTurnIndex,
  isRunning = false,
  pendingConfirm = null,
  expanded = false,
  macOverlay = false,
  activeTab,
  onChangeTab,
  onToggleExpand,
  onSelectTurn,
  onClose,
  onRevealJsonl,
  onRevealPath,
  onUpdateNotes,
  onForkCurrent,
  onForkFromEntry,
  onJumpToEntry,
  onSaveRule,
}: LuminousLensProps) {
  const [creatingRule, setCreatingRule] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [ruleSlot, setRuleSlot] = useState<RuleSlot>('before_stop');
  const [ruleAction, setRuleAction] = useState<RuleActionKind>('run');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleArgvText, setRuleArgvText] = useState('cargo check --quiet');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const playback = useKineticPlayback(session.id, selectedTurnIndex);
  const branchNodes = useMemo(() => buildBranchTree(entries), [entries]);
  const totalTurns = useMemo(
    () => Math.max(1, selectedTurnIndex, entries.filter((e) => e.type === 'user').length),
    [entries, selectedTurnIndex],
  );
  const turnIndices = useMemo(
    () => Array.from({ length: totalTurns }, (_, idx) => idx + 1).slice(-5),
    [totalTurns],
  );

  const handleSlotChange = (nextSlot: RuleSlot) => {
    setRuleSlot(nextSlot);
    const firstAllowed = ALLOWED_ACTIONS_BY_SLOT[nextSlot][0].value;
    setRuleAction(firstAllowed);
    setRuleError(null);
  };

  const handleCreateRule = (e: FormEvent) => {
    e.preventDefault();
    const name = ruleName.trim();
    if (!name) {
      setRuleError('请填写规则名称');
      return;
    }

    let argv: string[] | undefined;
    if (ruleAction === 'run') {
      const raw = ruleArgvText.trim();
      if (!raw) {
        setRuleError('确定性 run 规则必须提供静态 argv 参数数组');
        return;
      }
      if (/[|&;`$()<>]/.test(raw)) {
        setRuleError('安全红线：禁止 Shell 拼接符（| && ; $()），请仅填静态命令参数');
        return;
      }
      argv = raw.split(/\s+/).filter(Boolean);
    }

    const newRule: Rule = {
      id: `rule-${Date.now().toString(16).slice(-5)}`,
      name,
      slot: ruleSlot,
      scope: 'global',
      enabled: true,
      actionKind: ruleAction,
      description: ruleDesc.trim() || (argv ? `静态执行 ${argv.join(' ')}` : name),
      argv,
      timeoutSecs: ruleAction === 'run' ? 30 : undefined,
      maxTriggersPerRun: ruleAction === 'run' ? 2 : undefined,
    };

    onSaveRule(newRule);
    setRuleName('');
    setRuleDesc('');
    setRuleError(null);
    setCreatingRule(false);
  };

  const tabs = [
    { id: 'context', label: '循环与上下文' },
    { id: 'branches', label: '分支' },
    { id: 'rules', label: '规则' },
  ] as const;

  const playPill = (
    <button
      type="button"
      data-testid="kinetic-play-btn"
      data-playing={playback.isPlaying ? 'true' : 'false'}
      className="sv-play-pill"
      onClick={playback.togglePlayback}
    >
      {playback.isPlaying ? (
        <>
          <Square size={9} fill="currentColor" aria-hidden="true" />
          <span>停止</span>
        </>
      ) : (
        <>
          <Play size={9} fill="currentColor" aria-hidden="true" />
          <span>演示</span>
        </>
      )}
    </button>
  );

  /* ================= FULL-WINDOW LENS ================= */
  if (expanded) {
    return (
      <section
        aria-label="明窗全窗口全景模式"
        data-testid="luminous-lens-panel"
        data-expanded="true"
        className="sv-lens-shell flex flex-col min-h-0 min-w-0"
      >
        {/* 48px bar with macOS overlay traffic-light clearance & drag region */}
        <header
          data-tauri-drag-region
          className="h-12 shrink-0 pr-6 border-b grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3"
          style={{ borderColor: 'var(--sv-border)', paddingInlineStart: macOverlay ? '84px' : '20px' }}
        >
          {/* Left: brand + turn switcher (←/→ keyboard stepping lives in App) */}
          <div className="flex items-center gap-5 min-w-0">
            <span
              className="inline-flex items-center gap-2 text-[15px] shrink-0"
              style={{ color: 'var(--sv-ink)', fontWeight: 600 }}
            >
              <StarVesselMark size={19} className="shrink-0" />
              明窗
            </span>

            {onSelectTurn && (
              <div data-testid="fs-turn-nav" role="group" aria-label="切换轮次" className="sv-seg shrink-0" data-quiet="true">
                {turnIndices.map((t) => (
                  <button
                    key={t}
                    type="button"
                    data-testid={`fs-turn-btn-${t}`}
                    aria-pressed={t === selectedTurnIndex}
                    aria-label={`第 ${t} 轮`}
                    onClick={() => onSelectTurn(t)}
                    className="sv-seg-btn sv-num"
                  >
                    T{String(t).padStart(2, '0')}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div role="tablist" aria-label="明窗全景视图" className="flex items-center gap-7 h-12" onKeyDown={handleTabListKeyDown}>
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                data-testid={`lens-tab-${item.id}`}
                aria-selected={activeTab === item.id}
                tabIndex={activeTab === item.id ? 0 : -1}
                onClick={() => onChangeTab(item.id)}
                className="sv-swiss-tab text-[14px]"
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-end gap-2 shrink-0">
            {activeTab === 'context' && playPill}
            {onToggleExpand && (
              <button
                type="button"
                data-testid="lens-collapse-btn"
                className="sv-btn sv-btn-ghost sv-btn-icon"
                aria-label="收起为侧栏"
                title="收起为侧栏 (Esc / ⌘⇧.)"
                onClick={onToggleExpand}
              >
                <Minimize2 size={13} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="sv-btn sv-btn-ghost sv-btn-icon"
              aria-label="关闭明窗透视"
              title="关闭明窗透视 (⌘.)"
              onClick={onClose}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </header>

        <FullscreenLensBody
          activeTab={activeTab}
          session={session}
          entries={entries}
          beat={beat}
          context={context}
          rules={rules}
          selectedTurnIndex={selectedTurnIndex}
          isRunning={isRunning}
          pendingConfirm={pendingConfirm}
          playback={playback}
          branchNodes={branchNodes}
          onSelectTurn={(t) => onSelectTurn?.(t)}
          onRevealJsonl={onRevealJsonl}
          onRevealPath={(p) => onRevealPath?.(p)}
          onUpdateNotes={onUpdateNotes}
          onForkCurrent={onForkCurrent}
          onForkFromEntry={(id) => (onForkFromEntry ? onForkFromEntry(id) : onForkCurrent())}
          onJumpToEntry={(entry) => {
            onToggleExpand?.();
            onJumpToEntry(entry);
          }}
          onSaveRule={onSaveRule}
          allowedActionsBySlot={ALLOWED_ACTIONS_BY_SLOT}
        />
      </section>
    );
  }

  /* ================= 348PX SIDE PANEL ================= */
  return (
    <aside
      aria-label="明窗透视面板"
      data-testid="luminous-lens-panel"
      data-expanded="false"
      className="sv-lens-shell flex flex-col min-h-0 border-l"
      style={{ borderColor: 'var(--sv-border)' }}
    >
      <div
        className="h-12 shrink-0 px-5 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div role="tablist" aria-label="明窗透视视图" className="flex items-center gap-[18px] h-full" onKeyDown={handleTabListKeyDown}>
          {tabs.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                data-testid={`lens-tab-${item.id}`}
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => onChangeTab(item.id)}
                className="sv-swiss-tab"
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-0.5 shrink-0 -mr-1.5">
          {onToggleExpand && (
            <button
              type="button"
              data-testid="lens-expand-btn"
              className="sv-btn sv-btn-ghost sv-btn-icon"
              aria-label="展开明窗全景 (⌘⇧.)"
              title="展开全窗口 (⌘⇧.)"
              onClick={onToggleExpand}
            >
              <Maximize2 size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            data-testid="toggle-luminous-lens"
            className="sv-btn sv-btn-ghost sv-btn-icon"
            aria-label="关闭明窗透视"
            aria-expanded={true}
            title="收起为刻度 (⌘.)"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="sv-scroll flex-1 min-h-0">
        {activeTab === 'context' && (
          <LoopKineticStage
            session={session}
            entries={entries}
            beat={beat}
            context={context}
            rules={rules}
            selectedTurnIndex={selectedTurnIndex}
            isRunning={isRunning}
            pendingConfirm={pendingConfirm}
            playbackOverride={playback}
          />
        )}

        {activeTab === 'branches' && (
          <div className="sv-lens-sec">
            <div className="flex items-center justify-between gap-2 pb-2.5">
              <span className="sv-label">会话分叉 · {branchNodes.length}</span>
              <button
                type="button"
                data-testid="lens-fork-btn"
                className="sv-link inline-flex items-center gap-1 text-xs"
                data-strong="true"
                title="从当前轮分叉（磁盘文件保持原样）"
                onClick={onForkCurrent}
              >
                <GitBranch size={12} aria-hidden="true" />
                分叉
              </button>
            </div>

            <ol className="sv-rows m-0 p-0 list-none" aria-label="因果分叉树节点">
              {branchNodes.map(({ entry, turnNumber, depth, isForkChild }) => {
                const isSelected = turnNumber > 0 && turnNumber === selectedTurnIndex;
                return (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() => onJumpToEntry(entry)}
                      data-selected={isSelected ? 'true' : 'false'}
                      className="sv-branch-row"
                      style={{ paddingInlineStart: depth > 0 ? 18 : 0 }}
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="sv-num" style={{ color: 'var(--sv-ink)', fontWeight: isSelected ? 600 : 400 }}>
                          {isForkChild ? '⑂ ' : ''}
                          {turnNumber > 0 ? `T${String(turnNumber).padStart(2, '0')}` : '分叉'}
                          <span style={{ color: 'var(--sv-ink-subtle)', fontWeight: 400 }}> · {entry.id}</span>
                        </span>
                        {entry.branch_label && (
                          <span className="text-[11.5px] shrink-0" style={{ color: 'var(--sv-ink-muted)' }}>
                            {entry.branch_label}
                          </span>
                        )}
                      </span>
                      <span className="block truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                        {entry.text ?? entry.branch_label ?? '分叉节点'}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            <p className="m-0 pt-3 text-[11.5px] leading-[1.6]" style={{ color: 'var(--sv-ink-subtle)' }}>
              分叉只复制对话，磁盘文件保持原样。
            </p>
          </div>
        )}

        {activeTab === 'rules' && (
          <div className="sv-lens-sec">
            <div className="flex items-center justify-between gap-2 pb-2.5">
              <span className="sv-label">规则 · {rules.length}</span>
              <button
                type="button"
                data-testid="add-rule-toggle-btn"
                className="sv-link inline-flex items-center gap-1 text-xs shrink-0"
                data-strong="true"
                onClick={() => setCreatingRule((v) => !v)}
              >
                {!creatingRule && <Plus size={12} aria-hidden="true" />}
                {creatingRule ? '取消' : '新增'}
              </button>
            </div>

            {creatingRule && (
              <form onSubmit={handleCreateRule} data-testid="create-rule-form" className="sv-form mb-4">
                <label htmlFor="sv-rule-name">名称</label>
                <input
                  id="sv-rule-name"
                  data-testid="rule-name-input"
                  type="text"
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="例如：提交前运行 cargo clippy"
                  className="sv-input-line"
                />

                <label htmlFor="sv-rule-slot">挂点</label>
                <select
                  id="sv-rule-slot"
                  value={ruleSlot}
                  onChange={(e) => handleSlotChange(e.target.value as RuleSlot)}
                  className="sv-input-line"
                >
                  {(Object.keys(SLOT_LABELS) as RuleSlot[]).map((slot) => (
                    <option key={slot} value={slot}>
                      {SLOT_LABELS[slot]}
                    </option>
                  ))}
                </select>

                <label htmlFor="sv-rule-action">动作</label>
                <select
                  id="sv-rule-action"
                  value={ruleAction}
                  onChange={(e) => setRuleAction(e.target.value as RuleActionKind)}
                  className="sv-input-line"
                >
                  {ALLOWED_ACTIONS_BY_SLOT[ruleSlot].map((act) => (
                    <option key={act.value} value={act.value}>
                      {act.label}
                    </option>
                  ))}
                </select>

                {ruleAction === 'run' ? (
                  <>
                    <label htmlFor="sv-rule-argv">静态 argv（零 Shell 拼接 · 30s · ≤2）</label>
                    <input
                      id="sv-rule-argv"
                      data-testid="rule-argv-input"
                      type="text"
                      value={ruleArgvText}
                      onChange={(e) => setRuleArgvText(e.target.value)}
                      className="sv-input-line sv-mono"
                    />
                  </>
                ) : (
                  <>
                    <label htmlFor="sv-rule-desc">提醒内容</label>
                    <input
                      id="sv-rule-desc"
                      type="text"
                      value={ruleDesc}
                      onChange={(e) => setRuleDesc(e.target.value)}
                      placeholder="规则说明"
                      className="sv-input-line"
                    />
                  </>
                )}

                {ruleError && (
                  <p className="sv-zone-alert" role="alert" style={{ marginBlockStart: 10 }}>
                    {ruleError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-3">
                  <button type="button" className="sv-btn sv-btn-ghost" onClick={() => setCreatingRule(false)}>
                    取消
                  </button>
                  <button type="submit" data-testid="save-rule-submit" className="sv-btn sv-btn-ink">
                    保存
                  </button>
                </div>
              </form>
            )}

            {rules.length === 0 ? (
              <div className="py-3 border-t text-[12.5px]" style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}>
                暂无规则
              </div>
            ) : (
              (Object.keys(SLOT_LABELS) as RuleSlot[]).map((slot) => {
                const slotRules = rules.filter((r) => r.slot === slot);
                if (slotRules.length === 0) return null;
                return (
                  <section key={slot} className="pb-4">
                    <h2 className="sv-label m-0 pb-1.5" style={{ color: 'var(--sv-ink-muted)' }}>
                      {SLOT_LABELS[slot]}
                    </h2>
                    <div className="sv-rows">
                      {slotRules.map((rule) => (
                        <div key={rule.id} className="sv-rule-row" data-enabled={rule.enabled ? 'true' : 'false'}>
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-[13px]" style={{ fontWeight: 600 }}>
                              {rule.name}
                            </span>
                            <label className="inline-flex items-center gap-1.5 cursor-pointer shrink-0 text-[11.5px]">
                              <input
                                type="checkbox"
                                checked={rule.enabled}
                                onChange={() => onSaveRule({ ...rule, enabled: !rule.enabled })}
                              />
                              <span style={{ color: 'var(--sv-ink-muted)' }}>{rule.enabled ? '启用' : '停用'}</span>
                            </label>
                          </div>
                          <div className="sv-num text-[11.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                            {rule.scope === 'global' ? '全局' : '项目 · 已验'} · {rule.actionKind}
                          </div>
                          {rule.argv && (
                            <div className="sv-mono text-[11.5px] truncate" style={{ color: 'var(--sv-ink)' }}>
                              {rule.argv.join(' ')}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                );
              })
            )}
          </div>
        )}
      </div>

      <div
        className="h-11 shrink-0 px-5 border-t flex items-center justify-between gap-2 text-[11.5px] sv-mono"
        style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
      >
        <span className="truncate" title={session.model}>
          {session.model}
        </span>
        <button type="button" className="sv-link shrink-0" data-strong="true" onClick={onRevealJsonl}>
          打开 .jsonl ↗
        </button>
      </div>
    </aside>
  );
}
