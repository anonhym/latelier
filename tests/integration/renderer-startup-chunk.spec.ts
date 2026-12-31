import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { build, type Rolldown } from 'vite';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const CODEMIRROR = /node_modules\/(@codemirror|@lezer)\//;

/** The renderer alone, in memory: the real config also builds main and preload. */
async function rendererChunks(): Promise<Rolldown.OutputChunk[]> {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  const result = (await build({
    configFile: false,
    root,
    logLevel: 'silent',
    define: { __APP_VERSION__: JSON.stringify(version) },
    resolve: { alias: { '@shared': path.join(root, 'shared'), '@': path.join(root, 'src') } },
    plugins: [react()],
    build: { write: false },
  })) as Rolldown.RolldownOutput;
  return result.output.filter((o): o is Rolldown.OutputChunk => o.type === 'chunk');
}

/** Everything the window parses before it can draw: the entry and its static imports. */
function startupClosure(chunks: Rolldown.OutputChunk[]): Rolldown.OutputChunk[] {
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  const names = new Set(chunks.filter((c) => c.isEntry).map((c) => c.fileName));
  // A Set iterates over what is added while iterating, so this walks the graph.
  for (const name of names) for (const next of byName.get(name)?.imports ?? []) names.add(next);
  return chunks.filter((c) => names.has(c.fileName));
}

const hasCodeMirror = (c: Rolldown.OutputChunk) => c.moduleIds.some((id) => CODEMIRROR.test(id));

describe('renderer startup chunk', () => {
  it('leaves CodeMirror to a chunk that loads on demand', async () => {
    const chunks = await rendererChunks();
    const startup = startupClosure(chunks);

    expect(startup.length).toBeGreaterThan(0);
    // CodeMirror has to be somewhere, or the check below proves nothing.
    expect(chunks.filter(hasCodeMirror).length).toBeGreaterThan(0);
    const leaked = startup.flatMap((c) => c.moduleIds.filter((id) => CODEMIRROR.test(id)));
    expect(leaked.map((id) => path.relative(root, id))).toEqual([]);
  }, 120_000);
});
