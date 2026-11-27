import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import { formatQuantity, parseQuantity, toInputText } from '../domain/units';
import type { MetricDef } from '../domain/types';

// ── Toasts ───────────────────────────────────────────────────────────────

interface ToastItem {
  id: number;
  text: string;
  error?: boolean;
}
let toasts: ToastItem[] = [];
const listeners = new Set<() => void>();
let toastSeq = 0;
export function toast(text: string, error = false) {
  const id = ++toastSeq;
  toasts = [...toasts, { id, text, error }];
  listeners.forEach((l) => l());
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    listeners.forEach((l) => l());
  }, error ? 6000 : 3000);
}
/** Run an async action and surface failures as an error toast. */
export async function attempt<T>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    if (ok) toast(ok);
    return r;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true);
    return undefined;
  }
}
export function Toasts() {
  const items = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => toasts,
  );
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.error ? 'error' : ''}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

// ── Layout bits ──────────────────────────────────────────────────────────

export function Card({
  title,
  icon,
  actions,
  children,
  flush,
  className = '',
}: {
  title?: ReactNode;
  icon?: string;
  actions?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  className?: string;
}) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          {icon && <Icon name={icon} className="faint" />}
          {typeof title === 'string' ? <h2>{title}</h2> : title}
          <div className="grow" />
          {actions}
        </div>
      )}
      <div className={`card-body ${flush ? 'flush' : ''}`}>{children}</div>
    </section>
  );
}

export function Empty({ icon = 'note', title, children, action }: { icon?: string; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} />
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div style={{ marginTop: 6 }}>{action}</div>}
    </div>
  );
}

export function Badge({ tone = '', children, title }: { tone?: string; children: ReactNode; title?: string }) {
  return (
    <span className={`badge ${tone}`} title={title}>
      {children}
    </span>
  );
}

// ── Modal ────────────────────────────────────────────────────────────────

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2 className="grow">{title}</h2>
          <button className="btn ghost sm icon" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Button that asks for confirmation inline (second click within 3 s). No browser dialogs. */
export function ConfirmButton({
  onConfirm,
  children,
  confirmText = 'Click again to confirm',
  className = 'btn ghost sm danger',
  title,
}: {
  onConfirm: () => void;
  children: ReactNode;
  confirmText?: string;
  className?: string;
  title?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      className={`${className} ${armed ? 'solid' : ''}`}
      title={title}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    >
      {armed ? confirmText : children}
    </button>
  );
}

// ── Autosaving fields ────────────────────────────────────────────────────

/** Single-line text that commits on blur / Enter. Escape reverts. */
export function EditText({
  value,
  onSave,
  placeholder,
  className = '',
  inline = true,
  autoFocus,
  ariaLabel,
}: {
  value: string;
  onSave: (v: string) => void;
  placeholder?: string;
  className?: string;
  inline?: boolean;
  autoFocus?: boolean;
  ariaLabel?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const shown = focused ? draft : value;
  return (
    <input
      className={`${inline ? 'inline' : ''} ${className}`}
      value={shown}
      placeholder={placeholder}
      autoFocus={autoFocus}
      aria-label={ariaLabel ?? placeholder}
      onFocus={() => {
        setDraft(value);
        setFocused(true);
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setFocused(false);
        if (draft !== value) onSave(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setDraft(value);
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
      }}
    />
  );
}

/** Multi-line text that grows with content and commits on blur. */
export function EditArea({
  value,
  onSave,
  placeholder,
  minRows = 2,
  inline = true,
  className = '',
  mono,
}: {
  value: string;
  onSave: (v: string) => void;
  placeholder?: string;
  minRows?: number;
  inline?: boolean;
  className?: string;
  mono?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  // Long text autosaves while typing (debounced) and on blur/unmount, so closing
  // the tab mid-paragraph loses at most the last second of typing.
  const pending = useRef<{ text: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const original = useRef(value);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const flush = () => {
    if (!pending.current) return;
    clearTimeout(pending.current.timer);
    const t = pending.current.text;
    pending.current = null;
    saveRef.current(t);
  };
  useEffect(() => () => flush(), []);
  const shown = focused ? draft : value;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [shown]);
  return (
    <textarea
      ref={ref}
      className={`${inline ? 'inline' : ''} ${mono ? 'mono' : ''} ${className}`}
      rows={minRows}
      value={shown}
      placeholder={placeholder}
      aria-label={placeholder}
      onFocus={() => {
        setDraft(value);
        original.current = value;
        setFocused(true);
      }}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        if (pending.current) clearTimeout(pending.current.timer);
        pending.current = { text, timer: setTimeout(flush, 1000) };
      }}
      onBlur={() => {
        setFocused(false);
        if (pending.current) flush();
        else if (draft !== value) onSave(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          // Revert to the text as it was when editing began.
          if (pending.current) clearTimeout(pending.current.timer);
          pending.current = null;
          setDraft(original.current);
          if (value !== original.current) onSave(original.current);
          requestAnimationFrame(() => (e.target as HTMLTextAreaElement).blur());
        }
      }}
    />
  );
}

/** Quantity input in a metric's unit. Accepts SI prefixes; shows a formatted value when idle. */
export function QuantityInput({
  value,
  metric,
  onSave,
  placeholder,
  className = '',
  ariaLabel,
}: {
  value: number | null;
  metric: Pick<MetricDef, 'unit' | 'si'> | undefined;
  onSave: (v: number | null) => void;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
}) {
  const [draft, setDraft] = useState('');
  const [focused, setFocused] = useState(false);
  const unit = metric?.unit ?? '';
  const si = metric?.si ?? false;
  const parsed = draft.trim() === '' ? null : parseQuantity(draft, unit);
  const invalid = focused && draft.trim() !== '' && parsed === null;
  return (
    <input
      className={`num ${className} ${invalid ? 'qty-err' : ''}`}
      value={focused ? draft : value === null ? '' : formatQuantity(value, unit, { si, digits: 4 })}
      placeholder={placeholder ?? (si ? `e.g. 20M ${unit}` : unit)}
      aria-label={ariaLabel}
      title={invalid ? `Not a number. Use SI prefixes like 20M, 450u, 2.2p` : undefined}
      onFocus={() => {
        setDraft(toInputText(value, si));
        setFocused(true);
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setFocused(false);
        if (draft.trim() === '' && value !== null) onSave(null);
        else if (parsed !== null && parsed !== value) onSave(parsed);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setDraft(toInputText(value, si));
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
      }}
    />
  );
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  className = '',
  ariaLabel,
}: {
  value: T;
  options: ReadonlyArray<T | { value: T; label: string }>;
  onChange: (v: T) => void;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <select className={className} value={value} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => {
        const v = typeof o === 'string' ? o : o.value;
        const l = typeof o === 'string' ? o : o.label;
        return (
          <option key={v} value={v}>
            {l}
          </option>
        );
      })}
    </select>
  );
}

export function TagsInput({ tags, onChange }: { tags: string[]; onChange: (t: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const t = draft.trim().replace(/,$/, '');
    if (t && !tags.includes(t)) onChange([...tags, t]);
    setDraft('');
  };
  return (
    <div className="row wrap" style={{ gap: 6 }}>
      {tags.map((t) => (
        <span className="chip" key={t}>
          {t}
          <button aria-label={`Remove ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>
            ×
          </button>
        </span>
      ))}
      <input
        className="inline small"
        style={{ width: 110 }}
        placeholder="+ tag"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          }
          if (e.key === 'Backspace' && !draft && tags.length) onChange(tags.slice(0, -1));
        }}
        onBlur={add}
      />
    </div>
  );
}

// ── Status vocab ─────────────────────────────────────────────────────────

export const TONE: Record<string, string> = {
  // compliance
  pass: 'pass',
  marginal: 'marginal',
  fail: 'fail',
  'no-data': '',
  // revision
  draft: '',
  simulated: 'info',
  reviewed: 'info',
  accepted: 'pass',
  rejected: 'fail',
  superseded: '',
  // issue
  open: 'fail',
  investigating: 'marginal',
  resolved: 'pass',
  'wont-fix': '',
  // severity
  critical: 'fail',
  major: 'marginal',
  minor: 'info',
  info: '',
  // decision
  proposed: 'info',
  // review
  planned: '',
  'in-progress': 'info',
  closed: 'pass',
  'accepted-risk': 'marginal',
  // block
  exploring: 'info',
  'in-design': 'accent',
  frozen: 'pass',
  abandoned: '',
  // project
  active: 'accent',
  'on-hold': 'marginal',
  completed: 'pass',
  archived: '',
  // assumption
  validated: 'pass',
  invalidated: 'fail',
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge tone={TONE[status] ?? ''}>
      <span className={`dot ${TONE[status] ?? ''}`} />
      {status.replace(/-/g, ' ')}
    </Badge>
  );
}

/** A select that looks like a status pill. */
export function StatusSelect<T extends string>({ value, options, onChange }: { value: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <select
      className={`status-select`}
      value={value}
      aria-label="Status"
      style={{ color: `var(--${TONE[value] === 'accent' ? 'accent' : TONE[value] || 'text-2'})` }}
      onChange={(e) => onChange(e.target.value as T)}
      onClick={(e) => e.stopPropagation()}
    >
      {options.map((o) => (
        <option key={o} value={o}>
          {o.replace(/-/g, ' ')}
        </option>
      ))}
    </select>
  );
}

/**
 * For irreversible, large-scope actions (delete a project, erase everything):
 * a dialog that states the consequence and needs the user to type a word.
 */
export function DangerButton({
  label,
  title,
  consequence,
  word,
  confirmLabel,
  onConfirm,
  className = 'btn sm danger',
}: {
  label: ReactNode;
  title: string;
  consequence: ReactNode;
  word: string;
  confirmLabel: string;
  onConfirm: () => void | Promise<unknown>;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const ok = typed.trim() === word;
  const close = () => {
    setOpen(false);
    setTyped('');
  };
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <Modal
          title={title}
          onClose={close}
          footer={
            <>
              <button className="btn ghost" onClick={close}>
                Cancel
              </button>
              <button
                className="btn danger solid"
                disabled={!ok}
                onClick={async () => {
                  close();
                  await onConfirm();
                }}
              >
                {confirmLabel}
              </button>
            </>
          }
        >
          <div className="stack">
            <div className="small">{consequence}</div>
            <label className="field">
              <span>
                Type <strong className="mono">{word}</strong> to confirm
              </span>
              <input
                autoFocus
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key === 'Enter' && ok) {
                    close();
                    await onConfirm();
                  }
                }}
              />
            </label>
          </div>
        </Modal>
      )}
    </>
  );
}
