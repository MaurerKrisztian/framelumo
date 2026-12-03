import { useState } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { Button, Field, Meter, Notice, Segmented, Switch } from '@framelumo/ui';
import type { ProtectOptions } from '../engine/security';
import { runJob } from '../lib/jobs';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ToolHero } from '../components/ToolLayout';
import type { PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { sourceOf } from './common';

/** A rough 0–1 strength: length and variety. */
function strength(pw: string): number {
  if (!pw) return 0;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/].filter((r) => r.test(pw)).length;
  return Math.min(1, (Math.min(pw.length, 16) / 16) * 0.7 + (kinds / 4) * 0.3);
}

export default function Protect({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Protector key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

function Protector({ page, item }: { page: PageInfo; item: PdfItem }) {
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [show, setShow] = useState(false);
  const [needPassword, setNeedPassword] = useState(true);
  const [printing, setPrinting] = useState<ProtectOptions['allowPrinting']>('high');
  const [copying, setCopying] = useState(true);
  const [changes, setChanges] = useState(true);
  const [comments, setComments] = useState(true);
  const [forms, setForms] = useState(true);
  const [owner, setOwner] = useState('');
  const job = useJob<File>();

  const limited = printing !== 'high' || !copying || !changes || !comments || !forms;
  const mismatch = needPassword && !!again && pw !== again;
  const ready = needPassword ? pw.length > 0 && pw === again : limited;
  const s = strength(pw);

  const run = () =>
    job.start('Protecting', async ({ progress, signal }) => {
      const options: ProtectOptions = {
        userPassword: needPassword ? pw : '',
        ownerPassword: owner || undefined,
        allowPrinting: printing,
        allowCopying: copying,
        allowChanges: changes,
        allowComments: comments,
        allowForms: forms,
      };
      const { pdfs } = await runJob({ op: 'protect', source: await sourceOf(item), options }, { onProgress: progress, signal });
      return pdfFile(pdfs![0], outName(item.name, 'protected'));
    });

  if (job.result) {
    return (
      <ResultPanel files={[job.result]} from={page.path} noContinue summary={needPassword ? 'Locked with AES-256. Keep the password somewhere safe: it cannot be recovered.' : 'Anyone can open it; the limits you chose apply.'} onBack={job.clear} />
    );
  }

  return (
    <div className="pd-work">
      <DocBar item={item} disabled={job.running} />
      <form
        className="pd-options fl-panel fl-panel-pad"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void run();
        }}
      >
        <Switch checked={needPassword} onChange={setNeedPassword} label="Needs a password to open" hint="Turn off to let anyone open it, with only the limits below." />
        {needPassword && (
          <div className="pd-options-grid">
            <Field label="Password">
              <div className="pd-password-row">
                <input className="fl-input" aria-label="Password" type={show ? 'text' : 'password'} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
                <Button variant="ghost" iconOnly icon={show ? <EyeOff /> : <Eye />} title={show ? 'Hide the password' : 'Show the password'} onClick={() => setShow(!show)} />
              </div>
              {pw && <Meter value={s} label={s < 0.4 ? 'Weak' : s < 0.7 ? 'Fair' : 'Strong'} />}
            </Field>
            <Field label="Type it again">
              <input className="fl-input" aria-label="Type the password again" type={show ? 'text' : 'password'} autoComplete="new-password" value={again} aria-invalid={mismatch || undefined} onChange={(e) => setAgain(e.target.value)} />
              {mismatch && <p className="pd-error">The passwords don't match.</p>}
            </Field>
          </div>
        )}

        <h3 className="fl-section-title">What people may do</h3>
        <Field label="Printing">
          <Segmented<ProtectOptions['allowPrinting']>
            label="Printing"
            value={printing}
            onChange={setPrinting}
            options={[
              { value: 'high', label: 'Allowed' },
              { value: 'low', label: 'Low quality only' },
              { value: 'none', label: 'Not allowed' },
            ]}
          />
        </Field>
        <div className="pd-switches">
          <Switch checked={copying} onChange={setCopying} label="Copy text and pictures" />
          <Switch checked={changes} onChange={setChanges} label="Change the document" />
          <Switch checked={comments} onChange={setComments} label="Add comments" />
          <Switch checked={forms} onChange={setForms} label="Fill in forms" />
        </div>
        <details className="pd-more-options">
          <summary>Owner password (optional)</summary>
          <Field label="Owner password" hint="Opens the file with no limits. Without one, a random one is used so the limits can't be lifted.">
            <input className="fl-input" aria-label="Owner password" type={show ? 'text' : 'password'} autoComplete="new-password" value={owner} onChange={(e) => setOwner(e.target.value)} />
          </Field>
        </details>
        <p className="fl-hint">Limits are respected by most PDF apps, but they are a request, not a lock. Only the password keeps people out.</p>
        <button type="submit" hidden />
      </form>
      {item.protected && <Notice>This PDF already has protection; the new settings replace it.</Notice>}
      {!needPassword && !limited && <Notice tone="warn">Choose a password or at least one limit.</Notice>}
      {job.error && <JobError message={job.error} />}
      {job.running ? (
        <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
      ) : (
        <div className="pd-cta">
          <Button variant="primary" size="lg" icon={<Lock />} disabled={!ready} onClick={() => void run()}>
            Protect PDF
          </Button>
          <span className="fl-dim">AES-256, the strongest PDF encryption.</span>
        </div>
      )}
    </div>
  );
}
