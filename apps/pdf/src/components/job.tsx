import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Notice, ProgressBar, useBeforeUnload } from '@framelumo/ui';
import { isAbortError } from '../lib/errors';

/** Runs a tool's job with progress and cancel; keeps its result until the settings change. */
export function useJob<R>() {
  const [progress, setProgress] = useState<number | null>(null);
  const [label, setLabel] = useState('Working');
  const [result, setResult] = useState<R | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useBeforeUnload(progress !== null, 'The PDF is still being made.');
  useEffect(() => () => controller.current?.abort(), []);

  const start = async (text: string, job: (run: { progress: (p: number) => void; signal: AbortSignal; label: (t: string) => void }) => Promise<R>): Promise<R | null> => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setResult(null);
    setError(null);
    setLabel(text);
    setProgress(0);
    try {
      const out = await job({ progress: (p) => !c.signal.aborted && setProgress(p), signal: c.signal, label: setLabel });
      if (c.signal.aborted) return null;
      setResult(out);
      return out;
    } catch (e) {
      if (!isAbortError(e) && !c.signal.aborted) setError((e as Error).message || String(e));
      return null;
    } finally {
      if (controller.current === c) {
        controller.current = null;
        setProgress(null);
      }
    }
  };
  return {
    start,
    cancel: () => controller.current?.abort(),
    clear: () => {
      controller.current?.abort();
      setResult(null);
      setError(null);
    },
    running: progress !== null,
    progress,
    label,
    result,
    error,
    setResult,
  };
}

export function JobProgress({ value, label, onCancel }: { value: number | null; label: string; onCancel: () => void }) {
  return (
    <div className="pd-progress fl-panel fl-panel-pad" role="status">
      <ProgressBar value={value !== null && value > 0 ? value : null} label={label} />
      <div className="pd-progress-row">
        <span className="fl-dim fl-num">
          {label}
          {value !== null && value > 0 ? ` ${Math.round(value * 100)}%` : '…'}
        </span>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function JobError({ message, children }: { message: string; children?: ReactNode }) {
  return (
    <Notice tone="error" title="That didn’t work">
      {message}
      {children}
    </Notice>
  );
}
