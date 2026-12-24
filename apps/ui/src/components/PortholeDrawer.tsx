import { X } from 'lucide-react';
import type {
  ConfirmRequest,
  ContextSnapshot,
  HookApplied,
  LoopBeat,
  Rule,
  SessionEntry,
  SessionSummary,
} from '../core/client';
import { indexTurns, type Inspection, type TurnIndex } from '../core/stream-reducer';
import { useT } from '../i18n';
import { BranchGraph } from './BranchGraph';
import { LoopKineticStage } from './LoopKineticStage';
import { RuleLoop } from './RuleLoop';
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
  const { porthole: t } = useT();
  const forks = turns.branches.filter(({ entry }) => entry.branch_label).length;
  const tabs: { id: PortholeTab; label: string }[] = [
    { id: 'inspect', label: t.tabs.inspect },
    ...(forks > 0 ? [{ id: 'branches' as const, label: t.tabs.branchesCount(forks + 1) }] : []),
    { id: 'rules', label: t.tabs.rules },
  ];
  const tab = tabs.some((item) => item.id === activeTab) ? activeTab : 'inspect';

  return (
    <aside aria-label={t.panelAria} data-testid="porthole-panel" className="sv-lens">
      <div className="sv-lens-top">
        <div role="tablist" aria-label={t.panelTabsAria} onKeyDown={handleTabListKeyDown}>
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              data-testid={`porthole-tab-${item.id}`}
              aria-selected={tab === item.id}
              tabIndex={tab === item.id ? 0 : -1}
              onClick={() => onChangeTab(item.id)}
              className="sv-swiss-tab"
            >
              {item.label}
            </button>
          ))}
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

      {tab === 'inspect' && (
        <LoopKineticStage
          key={`${session.id}:${selectedTurnIndex}`}
          turns={turns}
          entries={entries}
          beat={beat}
          context={context}
          rules={rules}
          selectedTurnIndex={selectedTurnIndex}
          inspection={inspection}
          pendingHooks={pendingHooks}
          isRunning={isRunning}
          pendingConfirm={pendingConfirm}
          onSelectTurn={onSelectTurn}
          onRevealPath={onRevealPath}
          onRevealJsonl={onRevealJsonl}
          onJumpToEntry={onJumpToEntry}
        />
      )}
      {tab === 'branches' && (
        <BranchGraph
          key={session.id}
          entries={entries}
          turns={turns}
          selectedTurnIndex={selectedTurnIndex}
          waiting={Boolean(pendingConfirm)}
          running={isRunning}
          onFork={onForkCurrent}
          onJump={onJumpToEntry}
        />
      )}
      {tab === 'rules' && (
        <RuleLoop
          key={session.id}
          rules={rules}
          entries={entries}
          turns={turns}
          onSaveRule={onSaveRule}
          onInspect={(turn, target) => {
            onSelectTurn?.(turn, target);
            onChangeTab('inspect');
          }}
        />
      )}
    </aside>
  );
}
