import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { GitBranch, Plus, X } from 'lucide-react';
import type {
  ConfirmRequest,
  ContextSnapshot,
  HookApplied,
  LoopBeat,
  Rule,
  RuleSlot,
  SessionEntry,
  SessionSummary,
} from '../core/client';
import { indexTurns, type Inspection, type TurnIndex } from '../core/stream-reducer';
import { modelLabel } from '../core/client';
import { useT } from '../i18n';
import { LoopKineticStage } from './LoopKineticStage';
import { requestsForTurn } from './request-history';
import { RuleTrace } from './RequestTrace';
import { handleTabListKeyDown } from './tablist-keys';

export type PortholeTab = 'inspect' | 'branches' | 'rules';

export interface PortholeDrawerProps {
  session: SessionSummary;
  entries: SessionEntry[];
  turns?: TurnIndex;
  beat: LoopBeat;
  context: ContextSnapshot;
  rules: Rule[];
  selectedTurnIndex: number;
  inspection?: Inspection;
  pendingHooks?: HookApplied[];
  isRunning?: boolean;
  pendingConfirm?: ConfirmRequest | null;
  activeTab: PortholeTab;
  onChangeTab: (tab: PortholeTab) => void;
  onSelectTurn?: (turnIndex: number, inspection?: Inspection) => void;
  onClose: () => void;
  onRevealJsonl: () => void;
  onRevealPath?: (path: string) => void;
  onForkCurrent: () => void;
  onJumpToEntry: (entry: SessionEntry, hookId?: string) => void;
  onSaveRule: (rule: Rule) => void;
}

const RULE_SLOTS: RuleSlot[] = ['before_prompt', 'before_tool', 'after_tool', 'on_stuck', 'before_stop'];

/**
 * The single 380px Porthole drawer (⌘.).
 * Default tabs: Inspect | Rules. Branches appears on demand once a session has a fork.
 */
export function PortholeDrawer({
  session,
  entries,
  turns = indexTurns(entries),
  beat,
  context,
  rules,
  selectedTurnIndex,
  inspection,
  pendingHooks,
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
  const { porthole: t, loopStage: stage } = useT();
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current && !(inspection && activeTab === 'inspect')) scroller.current.scrollTop = 0;
  }, [session.id, selectedTurnIndex, inspection, activeTab]);
  const [creatingRule, setCreatingRule] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [ruleAction, setRuleAction] = useState<'run' | 'add_context'>('run');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleArgvText, setRuleArgvText] = useState('');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const viewingCurrent = selectedTurnIndex === turns.current.number;
  const branchNodes = turns.branches;
  const forkCount = branchNodes.filter(({ entry }) => entry.branch_label).length;
  const showBranchesTab = forkCount > 0;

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
      id: crypto.randomUUID(),
      name,
      slot: ruleAction === 'run' ? 'before_stop' : 'before_prompt',
      scope: 'global',
      enabled: true,
      actionKind: ruleAction,
      description: argv ? t.defaultRunDescription(argv.join(' ')) : ruleDesc.trim() || name,
      argv,
      timeoutSecs: ruleAction === 'run' ? 30 : undefined,
      maxTriggersPerRun: ruleAction === 'run' ? 2 : undefined,
    };

    onSaveRule(newRule);
    setRuleName('');
    setRuleDesc('');
    setRuleArgvText('');
    setRuleError(null);
    setCreatingRule(false);
  };

  const tabs: { id: PortholeTab; label: string }[] = [
    { id: 'inspect', label: t.tabs.inspect },
    ...(showBranchesTab
      ? [{ id: 'branches' as const, label: t.tabs.branchesCount(forkCount + 1) }]
      : []),
    { id: 'rules', label: t.tabs.rules },
  ];

  const effectiveTab: PortholeTab = tabs.some((item) => item.id === activeTab) ? activeTab : 'inspect';
  const steps = effectiveTab === 'rules'
    ? requestsForTurn(entries, turns, selectedTurnIndex, viewingCurrent && beat.state === 'reasoning', pendingHooks) : [];
  const ruleCount = steps.reduce((n, step) => n + step.hooks.length, 0);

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

      <div ref={scroller} className="sv-scroll flex-1 min-h-0">
        {effectiveTab === 'inspect' && (
          <LoopKineticStage
            key={`${session.id}:${selectedTurnIndex}`}
            turns={turns}
            entries={entries}
            beat={beat}
            context={context}
            selectedTurnIndex={selectedTurnIndex}
            inspection={inspection}
            pendingHooks={pendingHooks}
            isRunning={viewingCurrent && isRunning}
            pendingConfirm={viewingCurrent ? pendingConfirm : null}
            onSelectTurn={onSelectTurn}
            onRevealPath={onRevealPath}
            onJumpToEntry={onJumpToEntry}
          />
        )}

        {effectiveTab === 'branches' && (
          <div className="sv-lens-sec">
            <div className="flex items-center justify-between gap-2 pb-2.5">
              <span className="sv-label">{t.forksCount(forkCount)}</span>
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
              {branchNodes.map(({ entry, user, number: turnNumber, depth }) => {
                const isSelected = entry.type === 'user' && turnNumber > 0 && turnNumber === selectedTurnIndex;
                return (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() => onJumpToEntry(user ?? entry)}
                      data-selected={isSelected ? 'true' : 'false'}
                      className="sv-branch-row"
                      style={{ paddingInlineStart: Math.min(depth, 6) * 18 }}
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="sv-num" style={{ color: 'var(--sv-ink)', fontWeight: isSelected ? 600 : 400 }}>
                          {entry.branch_label ? '⑂ ' : ''}
                          {entry.type === 'user' && turnNumber > 0 ? stage.turn(turnNumber) : t.fork}
                          <span style={{ color: 'var(--sv-ink-subtle)', fontWeight: 400 }}> · {entry.id}</span>
                        </span>
                        {entry.type === 'user' && entry.branch_label && (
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
            {ruleCount > 0 && (
              <details className="sv-rule-events" key={selectedTurnIndex} data-testid="rule-events">
                <summary>{stage.ruleEvents(stage.turn(selectedTurnIndex), ruleCount)}</summary>
                {steps.map(({ hooks, assistant }, i) => hooks.length > 0 && (
                  <div key={assistant?.id} className="mt-2">
                    <button type="button" className="sv-link text-xs" title={stage.inspect} onClick={() => {
                      const { owner, hook } = hooks[0];
                      onSelectTurn?.(selectedTurnIndex, owner && { entryId: owner.id, ruleId: hook.ruleId });
                      onChangeTab('inspect');
                    }}>{stage.request(i + 1, steps.length)} ↗</button>
                    {hooks.map(({ hook, owner }, j) =>
                      <RuleTrace key={j} hook={hook} owner={owner} onJump={onJumpToEntry} />)}
                  </div>
                ))}
              </details>
            )}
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

                <label htmlFor="sv-rule-action">{t.action}</label>
                <select
                  id="sv-rule-action"
                  data-testid="rule-action-select"
                  value={ruleAction}
                  onChange={(e) => {
                    setRuleAction(e.target.value === 'run' ? 'run' : 'add_context');
                    setRuleError(null);
                  }}
                  className="sv-input-line"
                >
                  <option value="run">{t.checkBeforeStop}</option>
                  <option value="add_context">{t.promptReminder}</option>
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
                          {rule.actionKind === 'add_context' && (rule.content ?? rule.description) !== rule.name && (
                            <div className="text-[11.5px] break-words">{rule.content ?? rule.description}</div>
                          )}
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

      {turns.total > 0 && <div
        className="h-11 shrink-0 px-5 border-t flex items-center justify-between gap-2 text-[11.5px] sv-mono"
        style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
      >
        <span className="truncate" title={modelLabel(session)}>
          {modelLabel(session)}
        </span>
        <button type="button" className="sv-link shrink-0" data-strong="true" onClick={onRevealJsonl}>
          {t.openJsonl}
        </button>
      </div>}
    </aside>
  );
}
