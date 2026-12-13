import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function fileIfExists(candidate) {
  return existsSync(candidate) ? pathToFileURL(candidate).href : null;
}

function mapSpecifier(specifier) {
  const base = specifier.startsWith('@/') ? path.join(root, specifier.slice(2)) : null;
  if (!base) return null;
  return (
    fileIfExists(base) ||
    fileIfExists(`${base}.ts`) ||
    fileIfExists(`${base}.tsx`) ||
    fileIfExists(path.join(base, 'index.ts'))
  );
}

export async function resolve(specifier, context, nextResolve) {
  const mapped = mapSpecifier(specifier);
  if (mapped) return nextResolve(mapped, context);
  if (specifier.startsWith('.') && context.parentURL) {
    try {
      return await nextResolve(specifier, context);
    } catch (error) {
      const parent = fileURLToPath(context.parentURL);
      const abs = path.resolve(path.dirname(parent), specifier);
      const candidate =
        fileIfExists(`${abs}.ts`) ||
        fileIfExists(`${abs}.tsx`) ||
        fileIfExists(path.join(abs, 'index.ts'));
      if (candidate) return nextResolve(candidate, context);
      throw error;
    }
  }
  return nextResolve(specifier, context);
}
