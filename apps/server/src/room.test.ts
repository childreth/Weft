import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GridDocument } from '@weft/core';
import { Room } from './room';

describe('saving', () => {
  let dir: string;
  let open: Room[];
  const ydocFile = () => join(dir, 'page.ydoc');
  const jsonFile = () => join(dir, 'page.weft.json');
  const room = () => {
    const r = new Room('page', dir);
    open.push(r);
    return r;
  };
  const rename = (r: Room, name: string) => r.doc.updateNode(r.doc.getChildren(null)[0]!.id, { name });
  /** The first artboard's name in each file. */
  const inYdoc = () => {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, readFileSync(ydocFile()));
    return new GridDocument(ydoc).getChildren(null)[0]!.name;
  };
  const inJson = () => {
    const { nodes } = JSON.parse(readFileSync(jsonFile(), 'utf8')) as { nodes: { name: string; parentId: string | null }[] };
    return nodes.find((n) => n.parentId === null)!.name;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'weft-room-'));
    open = [];
    vi.useFakeTimers();
  });
  afterEach(() => {
    for (const r of open) r.close();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('saves the document while it is edited, and the readable copy once edits pause', () => {
    const r = room();
    for (let i = 1; i <= 20; i++) {
      rename(r, `Edit ${i}`);
      vi.advanceTimersByTime(200);
    }
    vi.advanceTimersByTime(300);
    expect(inYdoc()).toBe('Edit 20');
    expect(existsSync(jsonFile())).toBe(false);
    vi.advanceTimersByTime(1500);
    expect(inJson()).toBe('Edit 20');
  });

  it('writes the copy every 10 seconds when edits never pause', () => {
    const r = room();
    let i = 0;
    const editFor = (ms: number) => {
      for (const end = Date.now() + ms; Date.now() < end; vi.advanceTimersByTime(200)) rename(r, `Edit ${++i}`);
    };
    editFor(9800);
    expect(existsSync(jsonFile())).toBe(false);
    editFor(400);
    expect(inJson()).toBe('Edit 50');
    editFor(9000);
    expect(inJson()).toBe('Edit 50');
    editFor(1400);
    expect(Number(inJson().slice(5))).toBeGreaterThanOrEqual(100);
  });

  it('writes both when it closes, without waiting', () => {
    const r = room();
    rename(r, 'Last edit');
    r.close();
    expect([inYdoc(), inJson()]).toEqual(['Last edit', 'Last edit']);
  });

  it('brings a copy a crash left behind up to date when the document is opened, and leaves a current one alone', () => {
    const first = room();
    rename(first, 'Saved');
    first.flush();
    const old = readFileSync(jsonFile());
    rename(first, 'Before the crash');
    vi.advanceTimersByTime(300);
    vi.clearAllTimers(); // the process dies here, with the copy still to write
    writeFileSync(jsonFile(), old);
    utimesSync(jsonFile(), new Date(1000), new Date(1000));

    const second = room();
    expect(second.doc.getChildren(null)[0]!.name).toBe('Before the crash');
    vi.advanceTimersByTime(2000);
    expect(inJson()).toBe('Before the crash');

    writeFileSync(jsonFile(), 'untouched');
    room();
    vi.advanceTimersByTime(20_000);
    expect(readFileSync(jsonFile(), 'utf8')).toBe('untouched');
  });
});
