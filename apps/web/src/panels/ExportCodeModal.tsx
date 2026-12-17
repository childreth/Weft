import { useEffect, useMemo, useRef, useState } from 'react';
import { exportReactCode, type ExportedFile } from '@weft/core';
import { doc } from '../editor/editor';

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Modal code viewer for exporting an artboard, component, or frame as typed
 * React/TSX components + CSS Modules + `tokens.css`.
 */
export function ExportCodeModal({ nodeId, onClose }: { nodeId: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const result = useMemo(() => {
    try {
      return { ok: true as const, data: exportReactCode(doc, nodeId) };
    } catch (err) {
      return { ok: false as const, error: (err as Error).message };
    }
  }, [nodeId]);

  const files: ExportedFile[] = result.ok ? result.data.files : [];
  const [activePath, setActivePath] = useState(() => files[0]?.path ?? '');
  const [copied, setCopied] = useState<'file' | 'all' | null>(null);
  const active = files.find((f) => f.path === activePath) ?? files[0];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();

    // Fallback light-dismiss for browsers without `closedby="any"` (Safari).
    const onBackdropClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) dialog.close();
    };
    const needsFallback = !('closedBy' in HTMLDialogElement.prototype);
    if (needsFallback) dialog.addEventListener('click', onBackdropClick);
    return () => {
      if (needsFallback) dialog.removeEventListener('click', onBackdropClick);
    };
  }, []);

  const copyText = async (text: string, kind: 'file' | 'all') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      setTimeout(() => setCopied((c) => (c === kind ? null : c)), 1500);
    } catch {
      // Clipboard may be unavailable; user can still select text directly.
    }
  };

  const copyAll = () => {
    const combined = files.map((f) => `// === ${f.path} ===\n${f.content}`).join('\n');
    void copyText(combined, 'all');
  };

  const downloadAll = () => {
    files.forEach((f, i) => {
      setTimeout(() => {
        downloadText(f.path, f.content, f.language === 'css' ? 'text/css;charset=utf-8' : 'text/typescript;charset=utf-8');
      }, i * 120);
    });
  };

  const closedByAttr = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      className="gf-code-dialog"
      data-testid="export-code-dialog"
      aria-labelledby="export-code-title"
      onClose={onClose}
      {...closedByAttr}
    >
      <div className="gf-code-dialog-head">
        <div className="gf-code-dialog-heading">
          <h2 id="export-code-title" className="gf-code-dialog-title">
            {result.ok ? `Export React · ${result.data.entryComponent}` : 'Export React'}
          </h2>
          {result.ok && (
            <span className="gf-code-dialog-meta">
              {files.length} {files.length === 1 ? 'file' : 'files'} · TSX + CSS Modules
            </span>
          )}
        </div>
        <div className="gf-code-dialog-actions">
          {active && (
            <>
              <button
                type="button"
                className="gf-tool"
                data-testid="export-code-copy"
                onClick={() => void copyText(active.content, 'file')}
              >
                {copied === 'file' ? 'Copied' : 'Copy file'}
              </button>
              <button
                type="button"
                className="gf-tool"
                onClick={() =>
                  downloadText(
                    active.path,
                    active.content,
                    active.language === 'css' ? 'text/css;charset=utf-8' : 'text/typescript;charset=utf-8',
                  )
                }
              >
                Download
              </button>
              {files.length > 1 && (
                <>
                  <button type="button" className="gf-tool" onClick={copyAll}>
                    {copied === 'all' ? 'Copied all' : 'Copy all'}
                  </button>
                  <button type="button" className="gf-tool" onClick={downloadAll}>
                    Download all
                  </button>
                </>
              )}
            </>
          )}
          <button
            type="button"
            className="gf-tool gf-code-dialog-close"
            aria-label="Close code export"
            onClick={() => dialogRef.current?.close()}
          >
            ×
          </button>
        </div>
      </div>

      {!result.ok ? (
        <div className="gf-code-dialog-err">{result.error}</div>
      ) : (
        <>
          <div className="gf-code-tabs" role="tablist" aria-label="Exported files">
            {files.map((f) => (
              <button
                key={f.path}
                type="button"
                role="tab"
                className={`gf-code-tab${f.path === active?.path ? ' is-active' : ''}`}
                aria-selected={f.path === active?.path}
                data-testid={`export-file-tab-${f.path}`}
                onClick={() => setActivePath(f.path)}
              >
                {f.path}
              </button>
            ))}
          </div>
          <pre className="gf-code-pre" data-testid="export-code-content">
            <code>{active?.content ?? ''}</code>
          </pre>
        </>
      )}
    </dialog>
  );
}
