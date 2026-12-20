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
import { useT } from '../i18n';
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

const RULE_SLOTS: RuleSlot[] = ['before_prompt', 'before_tool', 'after_tool', 'on_stuck', 'before_stop'];

/**
 * Frozen 5 Slot × Action matrix from docs/blueprint.md §3.3. The display labels live in the
 * `luminousLens.actions` dictionary, index-parallel to each slot's list here.
 */
const ACTION_KINDS_BY_SLOT: Record<RuleSlot, RuleActionKind[]> = {
  before_prompt: ['add_context'],
  before_tool: ['ask', 'skip', 'allow', 'edit_args'],
  after_tool: ['add_hint', 'run'],
  on_stuck: ['continue_with_hint', 'pause'],
  before_stop: ['continue_with_hint', 'run', 'pause'],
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
  const t = useT().luminousLens;
  const [creatingRule, setCreatingRule] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [ruleSlot, setRuleSlot] = useState<RuleSlot>('before_stop');
  const [ruleAction, setRuleAction] = useState<RuleActionKind>('run');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleArgvText, setRuleArgvText] = useState('cargo check --quiet');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const allowedActionsBySlot = useMemo(() => {
    const matrix = {} as Record<RuleSlot, { value: RuleActionKind; label: string }[]>;
    for (const slot of RULE_SLOTS) {
      matrix[slot] = ACTION_KINDS_BY_SLOT[slot].map((value, i) => ({ value, label: t.actions[slot][i] }));
    }
    return matrix;
  }, [t]);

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
    const firstAllowed = ACTION_KINDS_BY_SLOT[nextSlot][0];
    setRuleAction(firstAllowed);
    setRuleError(null);
  };

  const handleCreateRule = (e: FormEvent) => {
    e.preventDefault();
    const name = ruleName.trim();
    if (!name) {
      setRuleError(t.errorNameRequired);
      return;
    }

    let argv: string[] | undefined;
    if (ruleAction === 'run') {
      const raw = ruleArgvText.trim();
      if (!raw) {
        setRuleError(t.errorArgvRequired);
        return;
      }
      if (/[|&;`$()<>]/.test(raw)) {
        setRuleError(t.errorShellOperators);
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
      description: ruleDesc.trim() || (argv ? t.defaultRunDescription(argv.join(' ')) : name),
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
    { id: 'context', label: t.tabs.context },
    { id: 'branches', label: t.tabs.branches },
    { id: 'rules', label: t.tabs.rules },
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
          <span>{t.stop}</span>
        </>
      ) : (
        <>
          <Play size={9} fill="currentColor" aria-hidden="true" />
          <span>{t.demo}</span>
        </>
      )}
    </button>
  );

  /* ================= FULL-WINDOW LENS ================= */
  if (expanded) {
    return (
      <section
        aria-label={t.fullscreenAria}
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
              {t.lens}
            </span>

            {onSelectTurn && (
              <div data-testid="fs-turn-nav" role="group" aria-label={t.turnNavAria} className="sv-seg shrink-0" data-quiet="true">
                {turnIndices.map((turn) => (
                  <button
                    key={turn}
                    type="button"
                    data-testid={`fs-turn-btn-${turn}`}
                    aria-pressed={turn === selectedTurnIndex}
                    aria-label={t.turnAria(turn)}
                    onClick={() => onSelectTurn(turn)}
                    className="sv-seg-btn sv-num"
                  >
                    T{String(turn).padStart(2, '0')}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div role="tablist" aria-label={t.fullscreenTabsAria} className="flex items-center gap-7 h-12" onKeyDown={handleTabListKeyDown}>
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
                aria-label={t.collapseToPanel}
                title={t.collapseToPanelTitle}
                onClick={onToggleExpand}
              >
                <Minimize2 size={13} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="sv-btn sv-btn-ghost sv-btn-icon"
              aria-label={t.closeLens}
              title={t.closeLensTitle}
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
          onSelectTurn={(turn) => onSelectTurn?.(turn)}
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
          allowedActionsBySlot={allowedActionsBySlot}
        />
      </section>
    );
  }

  /* ================= 348PX SIDE PANEL ================= */
  return (
    <aside
      aria-label={t.panelAria}
      data-testid="luminous-lens-panel"
      data-expanded="false"
      className="sv-lens-shell flex flex-col min-h-0 border-l"
      style={{ borderColor: 'var(--sv-border)' }}
    >
      <div
        className="h-12 shrink-0 px-5 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div role="tablist" aria-label={t.panelTabsAria} className="flex items-center gap-[18px] h-full" onKeyDown={handleTabListKeyDown}>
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
              aria-label={t.expandAria}
              title={t.expandTitle}
              onClick={onToggleExpand}
            >
              <Maximize2 size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            data-testid="toggle-luminous-lens"
            className="sv-btn sv-btn-ghost sv-btn-icon"
            aria-label={t.closeLens}
            aria-expanded={true}
            title={t.collapseToRulerTitle}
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
              <span className="sv-label">{t.forksCount(branchNodes.length)}</span>
              <button
                type="button"
                data-testid="lens-fork-btn"
                className="sv-link inline-flex items-center gap-1 text-xs"
                data-strong="true"
                title={t.forkTitle}
                onClick={onForkCurrent}
              >
                <GitBranch size={12} aria-hidden="true" />
                {t.fork}
              </button>
            </div>

            <ol className="sv-rows m-0 p-0 list-none" aria-label={t.forkTreeAria}>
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
                          {turnNumber > 0 ? `T${String(turnNumber).padStart(2, '0')}` : t.fork}
                          <span style={{ color: 'var(--sv-ink-subtle)', fontWeight: 400 }}> · {entry.id}</span>
                        </span>
                        {entry.branch_label && (
                          <span className="text-[11.5px] shrink-0" style={{ color: 'var(--sv-ink-muted)' }}>
                            {entry.branch_label}
                          </span>
                        )}
                      </span>
                      <span className="block truncate" style={{ color: 'var(--sv-ink-muted)' }}>
                        {entry.text ?? entry.branch_label ?? t.forkNode}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            <p className="m-0 pt-3 text-[11.5px] leading-[1.6]" style={{ color: 'var(--sv-ink-subtle)' }}>
              {t.forkNote}
            </p>
          </div>
        )}

        {activeTab === 'rules' && (
          <div className="sv-lens-sec">
            <div className="flex items-center justify-between gap-2 pb-2.5">
              <span className="sv-label">{t.rulesCount(rules.length)}</span>
              <button
                type="button"
                data-testid="add-rule-toggle-btn"
                className="sv-link inline-flex items-center gap-1 text-xs shrink-0"
                data-strong="true"
                onClick={() => setCreatingRule((v) => !v)}
              >
                {!creatingRule && <Plus size={12} aria-hidden="true" />}
                {creatingRule ? t.cancel : t.add}
              </button>
            </div>

            {creatingRule && (
              <form onSubmit={handleCreateRule} data-testid="create-rule-form" className="sv-form mb-4">
                <label htmlFor="sv-rule-name">{t.name}</label>
                <input
                  id="sv-rule-name"
                  data-testid="rule-name-input"
                  type="text"
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder={t.namePlaceholder}
                  className="sv-input-line"
                />

                <label htmlFor="sv-rule-slot">{t.slot}</label>
                <select
                  id="sv-rule-slot"
                  value={ruleSlot}
                  onChange={(e) => handleSlotChange(e.target.value as RuleSlot)}
                  className="sv-input-line"
                >
                  {RULE_SLOTS.map((slot) => (
                    <option key={slot} value={slot}>
                      {t.slots[slot]}
                    </option>
                  ))}
                </select>

                <label htmlFor="sv-rule-action">{t.action}</label>
                <select
                  id="sv-rule-action"
                  value={ruleAction}
                  onChange={(e) => setRuleAction(e.target.value as RuleActionKind)}
                  className="sv-input-line"
                >
                  {allowedActionsBySlot[ruleSlot].map((act) => (
                    <option key={act.value} value={act.value}>
                      {act.label}
                    </option>
                  ))}
                </select>

                {ruleAction === 'run' ? (
                  <>
                    <label htmlFor="sv-rule-argv">{t.argvLabel}</label>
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
                    <label htmlFor="sv-rule-desc">{t.reminderText}</label>
                    <input
                      id="sv-rule-desc"
                      type="text"
                      value={ruleDesc}
                      onChange={(e) => setRuleDesc(e.target.value)}
                      placeholder={t.reminderPlaceholder}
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
                    {t.cancel}
                  </button>
                  <button type="submit" data-testid="save-rule-submit" className="sv-btn sv-btn-ink">
                    {t.save}
                  </button>
                </div>
              </form>
            )}

            {rules.length === 0 ? (
              <div className="py-3 border-t text-[12.5px]" style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}>
                {t.noRules}
              </div>
            ) : (
              RULE_SLOTS.map((slot) => {
                const slotRules = rules.filter((r) => r.slot === slot);
                if (slotRules.length === 0) return null;
                return (
                  <section key={slot} className="pb-4">
                    <h2 className="sv-label m-0 pb-1.5" style={{ color: 'var(--sv-ink-muted)' }}>
                      {t.slots[slot]}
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
                              <span style={{ color: 'var(--sv-ink-muted)' }}>{rule.enabled ? t.enabled : t.disabled}</span>
                            </label>
                          </div>
                          <div className="sv-num text-[11.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                            {rule.scope === 'global' ? t.scopeGlobal : t.scopeProject} · {rule.actionKind}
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
          {t.openJsonl}
        </button>
      </div>
    </aside>
  );
}
