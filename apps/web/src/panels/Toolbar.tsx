import { useSyncExternalStore } from 'react';
import { history } from '../editor/editor';
import { openDocument, pickImages, saveDocument } from '../editor/files';
import { useEditor } from '../editor/store';
import { zoomTo, zoomToFit } from '../editor/viewport';
import { RemoteAccess } from './RemoteAccess';

const STATUS_LABEL = {
  local: 'Local only',
  connecting: 'Connecting…',
  connected: 'Live',
  disconnected: 'Offline',
} as const;

export function Toolbar() {
  const zoom = useEditor((s) => s.camera.zoom);
  const notice = useEditor((s) => s.notice);
  const connection = useEditor((s) => s.connection);
  const collaborators = useEditor((s) => s.collaborators);
  const activity = useEditor((s) => s.agentActivity);
  // Undo/redo enablement follows the stack, including steps that change only fonts or tokens.
  useSyncExternalStore(
    (l) => history.subscribe(l),
    () => `${history.canUndo()} ${history.canRedo()}`,
  );

  return (
    <header className="gf-toolbar">
      <span className="gf-brand">Weft</span>
      <div className="gf-tool-group" role="group" aria-label="Insert">
        <button className="gf-tool" onClick={pickImages} title="Add images (or drop or paste them onto the canvas)">
          Image…
        </button>
      </div>
      <div className="gf-tool-group" role="group" aria-label="File">
        <button className="gf-tool" onClick={() => void saveDocument()} title="Download this document as a .weft file">
          Save
        </button>
        <button className="gf-tool" onClick={openDocument} title="Add the artboards from a .weft file to this document">
          Open…
        </button>
      </div>
      <div className="gf-tool-group">
        <button className="gf-tool" disabled={!history.canUndo()} onClick={() => history.undo()} title="Undo (⌘Z)">
          Undo
        </button>
        <button className="gf-tool" disabled={!history.canRedo()} onClick={() => history.redo()} title="Redo (⇧⌘Z)">
          Redo
        </button>
      </div>
      {activity && (
        <span className="gf-activity" role="status" data-testid="agent-activity">
          {activity.name} · {activity.action ?? activity.tool.replace(/_/g, ' ')}
        </span>
      )}
      {notice && (
        <span className="gf-notice" role="status">
          {notice}
        </span>
      )}
      <div className="gf-tool-group gf-push-right">
        {collaborators.map((c) => (
          <span
            key={c.clientId}
            className="gf-avatar"
            data-kind={c.kind}
            style={{ background: c.color }}
            title={c.agent ? [c.name, c.agent.model, c.agent.client].filter(Boolean).join(' · ') : c.name}
          >
            {c.name.charAt(0)}
          </span>
        ))}
        <RemoteAccess />
        <span className="gf-status" data-status={connection} data-testid="connection" title={STATUS_LABEL[connection]}>
          <span className="gf-status-dot" />
          {STATUS_LABEL[connection]}
        </span>
      </div>
      <div className="gf-tool-group">
        <button className="gf-tool" onClick={() => zoomToFit()} title="Zoom to fit (⇧1)">
          Fit
        </button>
        <button className="gf-tool gf-zoom" onClick={() => zoomTo(1, useEditor.getState().selection)} title="Zoom to 100%, centred on the selection (⌘0)" data-testid="zoom">
          {Math.round(zoom * 100)}%
        </button>
      </div>
    </header>
  );
}
