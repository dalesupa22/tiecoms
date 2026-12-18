import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { extractMember, imageKind, openZip } from '../src/screens/zip-contents.ts';

async function makeZip(setup: (z: JSZip) => void) {
  const z = new JSZip(); setup(z);
  return z.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}

describe('explorador ZIP', () => {
  it('muestra carpetas y extrae exactamente el archivo elegido', async () => {
    const source = await makeZip(z => { z.file('Trabajo/Notas/uno.txt', 'uno\nñ'); z.file('Trabajo/dos.txt', 'dos'); });
    const result = await openZip(source);
    expect(result.entries.map(e => [e.path,e.directory])).toEqual(expect.arrayContaining([
      ['Trabajo',true], ['Trabajo/Notas',true], ['Trabajo/Notas/uno.txt',false], ['Trabajo/dos.txt',false],
    ]));
    expect(await (await extractMember(result,'Trabajo/Notas/uno.txt')).text()).toBe('uno\nñ');
    await expect(extractMember(result,'Trabajo')).rejects.toThrow();
  });
  it.each(['../afuera.txt', '/absolute.txt', 'carpeta/../escape.txt', 'C:/absoluto.txt', 'foo\\bar.txt'])('rechaza ruta peligrosa %s', async path => {
    await expect(openZip(await makeZip(z => z.file(path,'x', { createFolders:false })))).rejects.toThrow();
  });
  it('rechaza un enlace simbólico', async () => {
    const z = new JSZip(); z.file('link','target',{unixPermissions:0o120777});
    await expect(openZip(await z.generateAsync({type:'arraybuffer', platform:'UNIX'}))).rejects.toThrow('symlink');
  });
  it('limita bytes descomprimidos realmente sin extraer el resto del ZIP', async () => {
    const source = await makeZip(z => z.file('bomba.txt',new Uint8Array(26 * 1024 * 1024)));
    const result = await openZip(source);
    await expect(extractMember(result,'bomba.txt')).rejects.toThrow('member-limit');
  });
  it('limita la vista previa de texto aunque el archivo esté comprimido', async () => {
    const source = await makeZip(z => z.file('grande.txt',new Uint8Array(1024 * 1024 + 1)));
    await expect(extractMember(await openZip(source),'grande.txt',1024 * 1024)).rejects.toThrow('member-limit');
  });
  it('no presenta GIF, SVG ni imagen de tamaño desmedido como imagen segura', async () => {
    for (const contents of ['<svg onload="alert(1)"/>','GIF89a' + '\x01\x00\x01\x00']) {
      await expect(imageKind(new Blob([contents]))).rejects.toThrow();
    }
    const image = new Uint8Array(24); image.set([137,80,78,71,13,10,26,10],0); image.set([73,72,68,82],12);
    const view = new DataView(image.buffer); view.setUint32(16, 10000); view.setUint32(20, 10000);
    await expect(imageKind(new Blob([image]))).rejects.toThrow();
  });
});
