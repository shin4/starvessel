import { useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUpRight, Plus } from 'lucide-react';
import type { Rule, RuleSlot, SessionEntry } from '../core/client';
import type { Inspection, TurnIndex } from '../core/stream-reducer';
import { useT } from '../i18n';

type NewRuleSlot = 'before_prompt' | 'before_stop';

interface Props {
  rules: Rule[];
  entries: SessionEntry[];
  turns: TurnIndex;
  onSaveRule: (rule: Rule) => void;
  onInspect: (turn: number, target: Inspection) => void;
}

/** The latest time a rule stepped in during this session. */
function lastRecord(entries: SessionEntry[], turns: TurnIndex, ruleId: string) {
  const entry = entries.findLast(e => e.hook_applied?.some(h => h.ruleId === ruleId));
  const hook = entry?.hook_applied?.findLast(h => h.ruleId === ruleId);
  const turn = entry && turns.nodes.get(entry.id)?.number;
  return entry && hook && turn ? { entry, hook, turn } : undefined;
}

function CreateRule({ slot, onSave, onClose }: { slot: NewRuleSlot; onSave: Props['onSaveRule']; onClose: () => void }) {
  const t = useT().porthole;
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [error, setError] = useState('');
  const run = slot === 'before_stop';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const title = name.trim();
    const text = content.trim();
    if (!title) return setError(t.errorNameRequired);
    if (run && !text) return setError(t.errorArgvRequired);
    if (run && /[|&;`$()<>]/.test(text)) return setError(t.errorShellOperators);
    const argv = run ? text.split(/\s+/) : undefined;
    onSave({
      id: crypto.randomUUID(), name: title, slot, scope: 'global', enabled: true,
      actionKind: run ? 'run' : 'add_context',
      description: argv ? t.defaultRunDescription(argv.join(' ')) : text || title,
      ...(argv && { argv, timeoutSecs: 30, maxTriggersPerRun: 2 }),
    });
    onClose();
  };

  return (
    <form onSubmit={submit} data-testid="create-rule-form" className="sv-form">
      <label htmlFor="sv-rule-name">{t.name}</label>
      <input id="sv-rule-name" data-testid="rule-name-input" type="text" className="sv-input-line" autoFocus
        value={name} onChange={e => setName(e.target.value)} placeholder={run ? t.namePlaceholder : t.reminderNamePlaceholder} />
      <label htmlFor="sv-rule-content">{run ? t.commandLabel : t.reminderText}</label>
      <input id="sv-rule-content" data-testid="rule-content-input" type="text" className={run ? 'sv-input-line sv-mono' : 'sv-input-line'}
        value={content} onChange={e => setContent(e.target.value)} placeholder={run ? t.commandPlaceholder : t.reminderPlaceholder} />
      {error && <p className="sv-zone-alert" role="alert">{error}</p>}
      <div className="flex justify-end gap-2 pt-3">
        <button type="button" className="sv-btn sv-btn-ghost" onClick={onClose}>{t.cancel}</button>
        <button type="submit" data-testid="save-rule-submit" className="sv-btn sv-btn-ink">{t.save}</button>
      </div>
    </form>
  );
}

/** Rules drawn where they act: five moments on the loop itself, with the way back on the left. */
export function RuleLoop({ rules, entries, turns, onSaveRule, onInspect }: Props) {
  const t = useT().porthole;
  const l = t.loop;
  const [creating, setCreating] = useState<NewRuleSlot>();

  const moment = (slot: RuleSlot) => {
    const addable = slot === 'before_prompt' || slot === 'before_stop';
    return (
      <section className="sv-loop-moment" data-testid={'rule-slot-' + slot} data-slot={slot}>
        <h2>
          {t.slotShort[slot]}
          {addable && <button type="button" data-testid={'add-rule-' + slot} aria-expanded={creating === slot}
            aria-label={t.addAt(t.slotShort[slot])} title={slot === 'before_stop' ? t.checkBeforeStop : t.promptReminder}
            onClick={() => setCreating(creating === slot ? undefined : slot)}><Plus size={12} aria-hidden="true" /></button>}
        </h2>
        {addable && creating === slot && <CreateRule slot={slot} onSave={onSaveRule} onClose={() => setCreating(undefined)} />}
        {rules.filter(rule => rule.slot === slot).map(rule => {
          const record = lastRecord(entries, turns, rule.id);
          const text = rule.content ?? rule.description;
          return (
            <div key={rule.id} className="sv-loop-rule" data-enabled={rule.enabled}>
              <div>
                <div>{rule.name}</div>
                <p>
                  <span>{rule.scope === 'global' ? t.scopeGlobal : t.scopeProject}</span>
                  {rule.argv ? <code className="sv-mono">{rule.argv.join(' ')}</code> : <span>{t.actionNames[rule.actionKind]}</span>}
                </p>
                {rule.actionKind === 'add_context' && text !== rule.name && <p>{text}</p>}
                {record && (
                  <button type="button" className="sv-link" data-testid="rule-record"
                    onClick={() => onInspect(record.turn, { entryId: record.entry.id, ruleId: rule.id })}>
                    {record.hook.kind === 'run' && record.hook.exitCode !== undefined
                      ? t.lastRun(record.turn, record.hook.exitCode) : t.lastHint(record.turn)}
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
              <button type="button" role="switch" className="sv-switch" aria-checked={rule.enabled} aria-label={rule.name}
                onClick={() => onSaveRule({ ...rule, enabled: !rule.enabled })} />
            </div>
          );
        })}
      </section>
    );
  };
  const node = (name: ReactNode, note: ReactNode) => <div className="sv-loop-node"><strong>{name}</strong><span>{note}</span></div>;

  return (
    <>
      <div className="sv-scroll sv-lens-scroll" data-testid="rule-loop">
        <p className="sv-lens-intro">{t.rulesIntro}</p>
        <div className="sv-loop">
          <div className="sv-loop-round">
            {moment('before_prompt')}
            {node(l.model, l.modelNote)}
            {moment('before_tool')}
            {node(l.vessel, l.vesselNote)}
            {moment('after_tool')}
            {moment('on_stuck')}
            <p className="sv-loop-back">{l.back}</p>
          </div>
          {moment('before_stop')}
          {node(l.done, l.doneNote)}
        </div>
      </div>
      <div className="sv-lens-foot" data-side="start"><span>{t.rulesFile} <code className="sv-mono">~/.starvessel/rules/</code></span></div>
    </>
  );
}
