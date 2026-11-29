// The trip assistant's chat panel.
//
// Everything the assistant is allowed to know or do lives in src/lib/
// assistant.ts; this file is the surface. Three rules shape it.
//
// The AI only proposes. A reply's actions render as buttons and nothing in the
// trip changes until the traveller taps one. Every applied action hands back
// an undo, so a tap is never a one-way door.
//
// Context is built at ask time, not at mount. The traveller may have changed
// filters or added a stop since the last question, and a reply reasoning about
// a stale trip is worse than no reply.
//
// Actions are validated at reply time against the trip as it is then. The
// model answered a question about a trip that may since have moved on, so a
// chip is only shown if it still makes sense.

import { useEffect, useRef, useState } from 'react';
import { askAssistant, AskFailed, type AskError } from '../api/assistant';
import {
  MAX_QUESTION,
  parseReply,
  questionOk,
  type ActionState,
  type AssistantAction,
  type AssistantContext,
} from '../lib/assistant';
import { t, type TKey } from '../lib/i18n';

export interface AssistantProps {
  /** Read the trip as it is right now. Called once per question. */
  readContext: () => AssistantContext;
  /** Read the state actions are checked against. Called once per reply. */
  readActionState: () => ActionState;
  /**
   * Carry out one action and return a function that reverses it, or null if
   * it turned out not to be applicable after all.
   */
  apply: (action: AssistantAction) => (() => void) | null;
  /** What a stop is called, for action chip labels. */
  nameOf: (id: string) => string | undefined;
}

interface Ask {
  question: string;
  answer?: string;
  actions: AssistantAction[];
  error?: AskError;
}

/** What tapping this chip will do, in the traveller's language. */
function actionLabel(action: AssistantAction, nameOf: (id: string) => string | undefined): string {
  switch (action.kind) {
    case 'add_stops':
      return action.ids.length === 1
        ? `${t('asstActAdd')}: ${nameOf(action.ids[0]) ?? ''}`.trim()
        : `${t('asstActAdd')} (${action.ids.length})`;
    case 'remove_stops':
      return action.ids.length === 1
        ? `${t('asstActRemove')}: ${nameOf(action.ids[0]) ?? ''}`.trim()
        : `${t('asstActRemove')} (${action.ids.length})`;
    case 'focus_stop':
      return `${t('asstActFocus')}: ${nameOf(action.id) ?? ''}`.trim();
    case 'set_vibes':
      return `${t('asstActVibes')}: ${action.vibes.map((v) => t(`pers_${v}` as TKey)).join(', ')}`;
    case 'show_categories':
      return t('asstActCats');
    case 'set_detour':
      return t('asstActDetour', { n: action.minutes });
    case 'optimize_plan':
      return t('asstActOptimize');
  }
}

export default function Assistant({ readContext, readActionState, apply, nameOf }: AssistantProps) {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [asks, setAsks] = useState<Ask[]>([]);
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  // Undo handlers, keyed "askIndex:actionIndex". Kept in a ref because they
  // close over the state at apply time and must not be recreated by a render.
  const undos = useRef(new Map<string, () => void>());

  // Keep the newest turn in view as replies land.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [asks, busy]);

  async function send(text: string) {
    const q = text.trim();
    if (!questionOk(q) || busy) return;
    setQuestion('');
    setAsks((prev) => [...prev, { question: q, actions: [] }]);
    setBusy(true);
    try {
      const raw = await askAssistant(q, readContext());
      // Validated here, against the trip as it is now rather than as it was
      // when the question was sent.
      const reply = parseReply({ answer: raw.answer, actions: raw.actions }, readActionState());
      setAsks((prev) =>
        prev.map((a, i) =>
          i === prev.length - 1
            ? reply
              ? { ...a, answer: reply.answer, actions: reply.actions }
              : { ...a, error: 'failed' as AskError }
            : a,
        ),
      );
    } catch (err) {
      const code = err instanceof AskFailed ? err.code : 'failed';
      setAsks((prev) => prev.map((a, i) => (i === prev.length - 1 ? { ...a, error: code } : a)));
    } finally {
      setBusy(false);
    }
  }

  function onApply(askIndex: number, actionIndex: number, action: AssistantAction) {
    const key = `${askIndex}:${actionIndex}`;
    const undo = apply(action);
    if (!undo) return;
    undos.current.set(key, undo);
    // Re-render so the chip becomes its Applied/Undo row.
    setAsks((prev) => [...prev]);
  }

  function onUndo(askIndex: number, actionIndex: number) {
    const key = `${askIndex}:${actionIndex}`;
    undos.current.get(key)?.();
    undos.current.delete(key);
    setAsks((prev) => [...prev]);
  }

  function clear() {
    setAsks([]);
    undos.current.clear();
  }

  if (!open) {
    return (
      <div className="assistant assistant-shut">
        <button type="button" className="assistant-open" onClick={() => setOpen(true)}>
          ✨ {t('asstOpen')}
        </button>
      </div>
    );
  }

  const suggestions = (['asstSugFood', 'asstSugGems', 'asstSugShort', 'asstSugPlan'] as const).map((k) =>
    t(k),
  );

  return (
    <div className="assistant">
      <div className="assistant-head">
        <h2>✨ {t('asstTitle')}</h2>
        <div className="assistant-head-btns">
          {asks.length > 0 && (
            <button type="button" className="assistant-clear" onClick={clear}>
              {t('asstClear')}
            </button>
          )}
          <button
            type="button"
            className="assistant-hide"
            aria-label={t('cancel')}
            onClick={() => setOpen(false)}
          >
            ✕
          </button>
        </div>
      </div>

      {asks.length > 0 && (
        <div className="assistant-log" ref={logRef} role="log" aria-live="polite">
          {asks.map((ask, i) => (
            <div key={i} className="assistant-turn">
              <p className="assistant-q">
                <span className="assistant-who">{t('asstYou')}</span>
                {ask.question}
              </p>
              {ask.answer && <p className="assistant-a">{ask.answer}</p>}
              {ask.error && <p className="assistant-err">{t(errKey(ask.error))}</p>}
              {ask.actions.length > 0 && (
                <div className="assistant-acts">
                  {ask.actions.map((action, j) =>
                    undos.current.has(`${i}:${j}`) ? (
                      <span key={j} className="assistant-done">
                        ✓ {t('asstApplied')}
                        <button type="button" onClick={() => onUndo(i, j)}>
                          {t('asstUndo')}
                        </button>
                      </span>
                    ) : (
                      <button
                        key={j}
                        type="button"
                        className="assistant-act"
                        onClick={() => onApply(i, j, action)}
                      >
                        {actionLabel(action, nameOf)}
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          ))}
          {busy && (
            <p className="assistant-wait">
              <span className="assistant-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              {t('asstThinking')}
            </p>
          )}
        </div>
      )}

      {asks.length === 0 && (
        <div className="assistant-sugs">
          {suggestions.map((s) => (
            <button key={s} type="button" onClick={() => send(s)} disabled={busy}>
              {s}
            </button>
          ))}
        </div>
      )}

      <form
        className="assistant-ask"
        onSubmit={(e) => {
          e.preventDefault();
          send(question);
        }}
      >
        <textarea
          value={question}
          maxLength={MAX_QUESTION}
          placeholder={t('asstPlaceholder')}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends; Shift+Enter starts a new line. A phone keyboard's
            // return key inserts a newline, which is why the button stays.
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(question);
            }
          }}
        />
        <button type="submit" className="assistant-send" disabled={busy || !questionOk(question)}>
          {busy ? t('asstThinking') : t('asstAsk')}
        </button>
      </form>

      <p className="assistant-note">{t('asstNote')}</p>
    </div>
  );
}

function errKey(code: AskError): 'asstErrRateLimited' | 'asstErrTimeout' | 'asstErrFailed' {
  if (code === 'rateLimited') return 'asstErrRateLimited';
  if (code === 'timeout') return 'asstErrTimeout';
  return 'asstErrFailed';
}
