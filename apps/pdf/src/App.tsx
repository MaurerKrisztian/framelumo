import { Suspense, useEffect } from 'react';
import { Spinner, toast, useIncomingFiles, useWebMcpTools } from '@framelumo/ui';
import { Hub } from './hub/Hub';
import { PAGE, POPULAR } from './pages';
import { preloadTool, TOOLS } from './registry';
import { navigate, useRoute } from './router';
import { workspace } from './state/workspace';
import { ToolLayout } from './components/ToolLayout';
import { warmUpPdfjs } from './lib/pdfjs';
import { warmUpEngine } from './lib/jobs';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

export function App() {
  const route = useRoute();

  // Files sent from another tool, shared from another app or opened with the installed app.
  useIncomingFiles(({ files }) => {
    const added = workspace.add(files);
    if (!added.length) toast('Those files are not PDFs or pictures.', { tone: 'error' });
  });

  useWebMcpTools(loadAgentTools, (m) => m.pdfTools({ navigate }));

  // Once the page has loaded, start pdf.js and the PDF engine (the offline cache downloads them
  // anyway), so the first file opens and the first job runs without waiting for them to start.
  useEffect(() => {
    if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    let idle = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      void warmUpPdfjs().catch(() => undefined);
      warmUpEngine();
    };
    // After the page's own files, so they don't share the connection with these.
    const loaded = () => {
      if ('requestIdleCallback' in window) idle = requestIdleCallback(start, { timeout: 1500 });
      else timer = setTimeout(start, 300);
    };
    if (document.readyState === 'complete') loaded();
    else window.addEventListener('load', loaded, { once: true });
    return () => {
      window.removeEventListener('load', loaded);
      if (idle) cancelIdleCallback(idle);
      clearTimeout(timer);
    };
  }, []);

  // Once the page is idle, load the most used tools, so switching to them is instant.
  useEffect(() => {
    const t = setTimeout(() => POPULAR.slice(0, 4).forEach(preloadTool), 2500);
    return () => clearTimeout(t);
  }, []);

  if (route === 'hub') return <Hub />;
  const Tool = TOOLS[route];
  const page = PAGE[route];
  return (
    <ToolLayout page={page}>
      <Suspense
        fallback={
          <div className="pd-loading">
            <Spinner label="Loading the tool" />
          </div>
        }
      >
        <Tool key={route} page={page} />
      </Suspense>
    </ToolLayout>
  );
}
