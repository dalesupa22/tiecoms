import { expect, it } from 'vitest';
import { fileLogo } from './file-logos.ts';

it('reconoce el lenguaje por la extensión o el nombre', () => {
  for (const [name, key] of [['app.PY', 'python'], ['a.tsx', 'react'], ['Dockerfile', 'docker'], ['x.test.js', 'javascript'], ['Main.java', 'openjdk']] as const) expect(fileLogo(name)?.key, name).toBe(key);
  for (const name of ['a.txt', 'a.docx', 'python', 'a.', 'x.constructor']) expect(fileLogo(name), name).toBeUndefined();
});
