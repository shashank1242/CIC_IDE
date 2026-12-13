import type { ViewMode } from './viewport';

export type UniverseMode = ViewMode | 'list';

const VIEWS: { id: UniverseMode; label: string; hint: string }[] = [
  { id: '2d', label: '2D', hint: 'Flat map: drag to pin, Alt+drag to propose a move' },
  { id: '3d', label: '3D', hint: 'In depth: entry points in front, deep code behind' },
  { id: 'list', label: 'List', hint: 'Search and read snippets as a list' },
];

/** The three ways to look at the code. */
export function ViewSwitch({ view, onView }: { view: UniverseMode; onView: (v: UniverseMode) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label="View">
      {VIEWS.map((v) => (
        <button key={v.id} role="radio" aria-checked={view === v.id} title={v.hint} onClick={() => onView(v.id)}>
          {v.label}
        </button>
      ))}
    </div>
  );
}
