import type { ReactNode } from 'react';
import { pickImages } from '../editor/files';
import { useEditor, type Tool } from '../editor/store';

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const ICONS: Record<Tool, ReactNode> = {
  select: <path {...stroke} d="M5 3.5 19.5 10l-6.2 2.1L11 18.5 5 3.5Z" />,
  frame: <path {...stroke} d="M8 3.5v17M16 3.5v17M3.5 8h17M3.5 16h17" />,
  text: <path {...stroke} d="M5 6V4.5h14V6M12 4.5v15M9 19.5h6" />,
};

const TOOLS: Array<{ tool: Tool; label: string; key: string }> = [
  { tool: 'select', label: 'Move', key: 'V' },
  { tool: 'frame', label: 'Frame', key: 'F' },
  { tool: 'text', label: 'Text', key: 'T' },
];

/** The drawing tools, floating over the canvas's top-left corner. */
export function ToolRail() {
  const tool = useEditor((s) => s.tool);
  return (
    <div className="gf-tool-rail" role="toolbar" aria-label="Tools" aria-orientation="vertical" data-testid="tool-rail">
      {TOOLS.map((t) => (
        <button
          key={t.tool}
          className={`gf-rail-tool${tool === t.tool ? ' is-active' : ''}`}
          aria-label={t.label}
          aria-pressed={tool === t.tool}
          title={`${t.label} (${t.key})`}
          // Keep focus on the canvas so tool shortcuts and Delete keep working after a click.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => useEditor.getState().setTool(t.tool)}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            {ICONS[t.tool]}
          </svg>
        </button>
      ))}
      <button
        className="gf-rail-tool"
        aria-label="Image"
        title="Add images (or drop or paste them onto the canvas)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={pickImages}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <rect {...stroke} x="3.5" y="4.5" width="17" height="15" rx="2" />
          <circle {...stroke} cx="9" cy="10" r="1.75" />
          <path {...stroke} d="m4 18 5.5-5.5 4 4 2.5-2.5 4.5 4.5" />
        </svg>
      </button>
    </div>
  );
}
