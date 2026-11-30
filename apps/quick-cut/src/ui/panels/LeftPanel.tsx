import { Captions, FolderOpen, Palette, Sparkles, Type, Wand2 } from 'lucide-react';
import { useEditor, type LeftTab } from '../../state/store';
import { cls } from '../common/controls';
import { CaptionsPanel } from './CaptionsPanel';
import { FiltersPanel, TextPanel, TransitionsPanel } from './Presets';
import { MediaPanel } from './MediaPanel';
import { ToolsPanel } from './ToolsPanel';

const TABS: { id: LeftTab; label: string; icon: typeof FolderOpen }[] = [
  { id: 'media', label: 'Media', icon: FolderOpen },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'captions', label: 'Captions', icon: Captions },
  { id: 'filters', label: 'Filters', icon: Palette },
  { id: 'transitions', label: 'Transitions', icon: Sparkles },
  { id: 'tools', label: 'Tools', icon: Wand2 },
];

export function LeftPanel() {
  const tab = useEditor((s) => s.leftTab);
  const set = useEditor((s) => s.set);
  return (
    <aside className="panel left-panel" aria-label="Library">
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={cls('tab', tab === t.id && 'on')} onClick={() => set({ leftTab: t.id })}>
            <t.icon size={17} />
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'media' && <MediaPanel />}
      {tab === 'text' && <TextPanel />}
      {tab === 'captions' && <CaptionsPanel />}
      {tab === 'filters' && <FiltersPanel />}
      {tab === 'transitions' && <TransitionsPanel />}
      {tab === 'tools' && <ToolsPanel />}
    </aside>
  );
}
