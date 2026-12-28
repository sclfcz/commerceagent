import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { hash } from './contracts.js';

/** Follow project imports instead of maintaining parallel dependency lists. */
export function evaluatorSourceRevision(roots: URL[]) {
  const repository = fs.realpathSync(
    fileURLToPath(new URL('../../', import.meta.url)),
  );
  const sources = new Map<string, string>();
  const visit = (file: string) => {
    const relative = path.relative(repository, file);
    if (
      relative.startsWith('..') ||
      path.isAbsolute(relative) ||
      relative.split(path.sep).includes('holdout')
    )
      throw new Error('evaluator_source_outside_scope');
    if (sources.has(relative)) return;
    const source = fs.readFileSync(file, 'utf8');
    sources.set(relative, source);
    if (!/\.[cm]?[jt]sx?$/.test(file)) return;
    for (const dependency of ts.preProcessFile(source, true, true)
      .importedFiles) {
      if (!dependency.fileName.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), dependency.fileName);
      const candidates = /\.[cm]?js$/.test(target)
        ? [
            target
              .replace(/\.js$/, '.ts')
              .replace(/\.mjs$/, '.mts')
              .replace(/\.cjs$/, '.cts'),
            target,
          ]
        : [
            target,
            `${target}.ts`,
            `${target}.tsx`,
            path.join(target, 'index.ts'),
          ];
      const resolved = candidates.find(
        (candidate) =>
          fs.existsSync(candidate) && fs.statSync(candidate).isFile(),
      );
      if (!resolved) throw new Error('evaluator_source_dependency_missing');
      visit(resolved);
    }
  };
  roots.forEach((root) => visit(fs.realpathSync(fileURLToPath(root))));
  // Package imports are versioned by the checked-in dependency graphs.
  for (const relative of ['package-lock.json', 'benchmarks/package-lock.json'])
    visit(path.join(repository, relative));
  return hash(
    [...sources.entries()].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  );
}
