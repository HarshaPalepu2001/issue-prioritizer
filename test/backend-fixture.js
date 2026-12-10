import { readFileSync } from 'node:fs';

// Keep application function bodies intact; substitute only module imports at
// controlled I/O boundaries, without requiring a Forge invocation in Node.
export function backendModule(file, bindings, exports) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const plain = source
    .replace(/^import\b[\s\S]*?;\r?\n/gm, '')
    .replace(/^export\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];?\r?\n?/gm, '')
    .replace(/^export\s+/gm, '');
  return new Function(...Object.keys(bindings), `${plain}\nreturn {${exports.join(',')}};`)(...Object.values(bindings));
}
