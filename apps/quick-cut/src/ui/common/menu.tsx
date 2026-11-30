import { CheckCircle2, Info, Loader2, XCircle } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { useEditor } from '../../state/store';
import { cls } from './controls';

export type MenuItem =
  | { type?: 'item'; label: string; icon?: ReactNode; shortcut?: string; onClick: () => void; disabled?: boolean; danger?: boolean }
  | { type: 'sep' };

interface MenuState {
  open: { x: number; y: number; items: MenuItem[] } | null;
  show: (x: number, y: number, items: MenuItem[]) => void;
  hide: () => void;
}

export const useMenu = create<MenuState>((set) => ({
  open: null,
  show: (x, y, items) => set({ open: { x, y, items } }),
  hide: () => set({ open: null }),
}));

export function openContextMenu(e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) {
  e.preventDefault?.();
  useMenu.getState().show(e.clientX, e.clientY, items);
}

export function ContextMenu() {
  const open = useMenu((s) => s.open);
  const hide = useMenu((s) => s.hide);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const x = Math.min(open.x, window.innerWidth - r.width - 8);
    const y = Math.min(open.y, window.innerHeight - r.height - 8);
    setPos({ x: Math.max(8, x), y: Math.max(8, y) });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      hide();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hide();
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('wheel', close, true);
    window.addEventListener('blur', hide);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('wheel', close, true);
      window.removeEventListener('blur', hide);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, hide]);

  if (!open) return null;
  return (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      style={{ left: pos?.x ?? open.x, top: pos?.y ?? open.y, visibility: pos ? 'visible' : 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {open.items.map((it, i) =>
        it.type === 'sep' ? (
          <div key={i} className="ctx-sep" />
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            className={cls('ctx-item', it.danger && 'danger')}
            disabled={it.disabled}
            onClick={() => {
              hide();
              it.onClick();
            }}
          >
            {it.icon}
            {it.label}
            {it.shortcut && <span className="sc">{it.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}

export function Toasts() {
  const toasts = useEditor((s) => s.toasts);
  const dismiss = useEditor((s) => s.dismissToast);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cls('toast', t.kind)} onClick={() => t.kind !== 'progress' && dismiss(t.id)}>
          {t.kind === 'success' && <CheckCircle2 size={16} />}
          {t.kind === 'error' && <XCircle size={16} />}
          {t.kind === 'info' && <Info size={16} />}
          {t.kind === 'progress' && <Loader2 size={16} className="spin" />}
          <span>{t.message}</span>
          {t.progress !== undefined && <span style={{ fontFamily: 'var(--mono)', color: 'var(--text-faint)' }}>{Math.round(t.progress * 100)}%</span>}
        </div>
      ))}
    </div>
  );
}
