import { useMemo, useState, type FormEvent } from 'react';
import { GitBranch, Plus, X } from 'lucide-react';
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
import { modelLabel } from '../core/client';
import { useT } from '../i18n';
import { LoopKineticStage, useKineticPlayback } from './LoopKineticStage';
import { handleTabListKeyDown } from './tablist-keys';

export type PortholeTab = 'inspect' | 'branches' | 'rules';

export interface BranchNodeItem {
  entry: SessionEntry;
  turnNumber: number;
  depth: number;
  isForkChild: boolean;
}

export interface PortholeDrawerProps {
  session: SessionSummary;
  entries: SessionEntry[];
  beat: LoopBeat;
  context: ContextSnapshot;
  rules: Rule[];
  selectedTurnIndex: number;
  isRunning?: boolean;
  pendingConfirm?: ConfirmRequest | null;
  activeTab: PortholeTab;
  onChangeTab: (tab: PortholeTab) => void;
  onSelectTurn?: (turnIndex: number) => void;
  onClose: () => void;
  onRevealJsonl: () => void;
  onRevealPath?: (path: string) => void;
  onForkCurrent: () => void;
  onJumpToEntry: (entry: SessionEntry) => void;
  onSaveRule: (rule: Rule) => void;
}

const RULE_SLOTS: RuleSlot[] = ['before_prompt', 'before_tool', 'after_tool', 'on_stuck', 'before_stop'];

/**
 * Frozen 5 Slot × Action matrix from docs/blueprint.md §3.3.
 * Plain-language display labels live in `porthole.actions`, index-parallel to each slot here.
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

/**
 * The single 380px Porthole drawer (⌘.).
 * Default tabs: Inspect | Rules. Branches appears on demand once a session has a fork.
 */
export function PortholeDrawer({
  session,
  entries,
  beat,
  context,
  rules,
  selectedTurnIndex,
  isRunning = false,
  pendingConfirm = null,
  activeTab,
  onChangeTab,
  onSelectTurn,
  onClose,
  onRevealJsonl,
  onRevealPath,
  onForkCurrent,
  onJumpToEntry,
  onSaveRule,
}: PortholeDrawerProps) {
  const t = useT().porthole;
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
  const forkCount = useMemo(() => branchNodes.filter((n) => n.isForkChild).length, [branchNodes]);
  const showBranchesTab = forkCount > 0 || activeTab === 'branches';

  const totalTurns = useMemo(
    () => Math.max(1, selectedTurnIndex, entries.filter((e) => e.type === 'user').length),
    [entries, selectedTurnIndex],
  );

  const handleSlotChange = (nextSlot: RuleSlot) => {
    setRuleSlot(nextSlot);
    setRuleAction(ACTION_KINDS_BY_SLOT[nextSlot][0]);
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

  const tabs: { id: PortholeTab; label: string }[] = [
    { id: 'inspect', label: t.tabs.inspect },
    ...(showBranchesTab
      ? [{ id: 'branches' as const, label: forkCount > 0 ? t.tabs.branchesCount(forkCount + 1) : t.tabs.branches }]
      : []),
    { id: 'rules', label: t.tabs.rules },
  ];

  const effectiveTab: PortholeTab = tabs.some((item) => item.id === activeTab) ? activeTab : 'inspect';

  return (
    <aside
      aria-label={t.panelAria}
      data-testid="porthole-panel"
      className="sv-porthole-shell flex flex-col min-h-0 border-l"
      style={{ borderColor: 'var(--sv-border)' }}
    >
      <div
        className="h-12 shrink-0 px-5 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--sv-border)' }}
      >
        <div
          role="tablist"
          aria-label={t.panelTabsAria}
          className="flex items-center gap-5 h-full"
          onKeyDown={handleTabListKeyDown}
        >
          {tabs.map((item) => {
            const active = effectiveTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                data-testid={`porthole-tab-${item.id}`}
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

        <button
          type="button"
          data-testid="close-porthole-btn"
          className="sv-btn sv-btn-ghost sv-btn-icon shrink-0 -mr-1.5"
          aria-label={t.closePorthole}
          title={t.closePortholeTitle}
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="sv-scroll flex-1 min-h-0">
        {effectiveTab === 'inspect' && (
          <LoopKineticStage
            session={session}
            entries={entries}
            beat={beat}
            context={context}
            rules={rules}
            selectedTurnIndex={selectedTurnIndex}
            totalTurns={totalTurns}
            isRunning={isRunning}
            pendingConfirm={pendingConfirm}
            onSelectTurn={onSelectTurn}
            onRevealPath={onRevealPath}
            playbackOverride={playback}
          />
        )}

        {effectiveTab === 'branches' && (
          <div className="sv-lens-sec">
            <div className="flex items-center justify-between gap-2 pb-2.5">
              <span className="sv-label">{t.forksCount(branchNodes.length)}</span>
              <button
                type="button"
                data-testid="porthole-fork-btn"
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

        {effectiveTab === 'rules' && (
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

            <p className="m-0 pb-3 text-[11.5px] leading-[1.55]" style={{ color: 'var(--sv-ink-subtle)' }}>
              {t.rulesIntro}
            </p>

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
                  data-testid="rule-action-select"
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
                    <label htmlFor="sv-rule-argv">{t.commandLabel}</label>
                    <input
                      id="sv-rule-argv"
                      data-testid="rule-argv-input"
                      type="text"
                      value={ruleArgvText}
                      onChange={(e) => setRuleArgvText(e.target.value)}
                      placeholder={t.commandPlaceholder}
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
              <div
                className="py-3 border-t text-[12.5px]"
                style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
              >
                {t.noRules}
              </div>
            ) : (
              RULE_SLOTS.map((slot) => {
                const slotRules = rules.filter((r) => r.slot === slot);
                if (slotRules.length === 0) return null;
                return (
                  <section key={slot} data-testid={`rule-slot-${slot}`} className="pb-4">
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
                              <span style={{ color: 'var(--sv-ink-muted)' }}>
                                {rule.enabled ? t.enabled : t.disabled}
                              </span>
                            </label>
                          </div>
                          <div className="text-[11.5px]" style={{ color: 'var(--sv-ink-subtle)' }}>
                            {rule.scope === 'global' ? t.scopeGlobal : t.scopeProject} · {t.actionNames[rule.actionKind]}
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
        <span className="truncate" title={modelLabel(session)}>
          {modelLabel(session)}
        </span>
        <button type="button" className="sv-link shrink-0" data-strong="true" onClick={onRevealJsonl}>
          {t.openJsonl}
        </button>
      </div>
    </aside>
  );
}
