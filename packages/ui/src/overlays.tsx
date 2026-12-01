import { useEffect, useId, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { Button } from './controls';

// ---------------------------------------------------------------------------
// Dialog (native <dialog>: focus trap, Esc to close and top-layer rendering for free)
// ---------------------------------------------------------------------------

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}

export function Dialog({ open, onClose, title, children, footer, wide }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`fl-dialog${wide ? ' fl-dialog-wide' : ''}`}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // Click on the backdrop (the dialog element itself, outside its content box).
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
          if (!inside) onClose();
        }
      }}
    >
      {open && (
        <>
          <div className="fl-dialog-head">
            <h2 id={titleId}>{title}</h2>
            <Button variant="ghost" size="sm" iconOnly icon={<X />} title="Close" onClick={onClose} />
          </div>
          <div className="fl-dialog-body">{children}</div>
          {footer && <div className="fl-dialog-foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

export type ToastTone = 'info' | 'success' | 'error';

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: ReactNode;
  action?: { label: string; onClick: () => void };
}

let toasts: ToastItem[] = [];
let nextToast = 1;
const toastListeners = new Set<() => void>();
const emitToasts = () => toastListeners.forEach((l) => l());

export function dismissToast(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emitToasts();
}

/** Shows a short message at the bottom of the screen. Returns its id. */
export function toast(message: ReactNode, opts: { tone?: ToastTone; duration?: number; action?: ToastItem['action'] } = {}): number {
  const id = nextToast++;
  toasts = [...toasts.slice(-3), { id, tone: opts.tone ?? 'info', message, action: opts.action }];
  emitToasts();
  const duration = opts.duration ?? (opts.tone === 'error' ? 7000 : 3800);
  if (duration > 0) setTimeout(() => dismissToast(id), duration);
  return id;
}

const TOAST_ICON = { info: Info, success: CheckCircle2, error: XCircle };

/** Renders the toast stack; mount once near the app root. */
export function Toaster() {
  const items = useSyncExternalStore(
    (l) => {
      toastListeners.add(l);
      return () => toastListeners.delete(l);
    },
    () => toasts,
  );
  return createPortal(
    <div className="fl-toasts" role="status" aria-live="polite">
      {items.map((t) => {
        const Icon = TOAST_ICON[t.tone];
        return (
          <div key={t.id} className={`fl-toast fl-toast-${t.tone}`}>
            <Icon aria-hidden="true" />
            <div style={{ flex: 1 }}>{t.message}</div>
            {t.action && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  t.action!.onClick();
                  dismissToast(t.id);
                }}
              >
                {t.action.label}
              </Button>
            )}
            <Button variant="ghost" size="sm" iconOnly icon={<X />} title="Dismiss" onClick={() => dismissToast(t.id)} />
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
