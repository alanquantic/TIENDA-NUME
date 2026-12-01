import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { encryptPdf, PdfEncryptError } from '../lib/pdf-encrypt';

// PDF mínimo de una página, con su tabla xref.
function minimalPdf(): Uint8Array {
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<<>>>>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj${object}endobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 4\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer<</Root 1 0 R/Size 4>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}
const PDF = minimalPdf();
const text = (pdf: Uint8Array) => Buffer.from(pdf).toString('latin1');

describe('PDF con contraseña', () => {
  it('cifra con AES-256 y permisos de lectura, impresión y notas', async () => {
    const out = text(await encryptPdf(PDF, 'cliente@ejemplo.com'));
    assert.match(out, /\/Encrypt /);
    assert.match(out, /\/CFM\s*\/AESV3/);
    assert.match(out, /\/R 6/);
  });

  it('la contraseña no queda escrita y cada copia es distinta', async () => {
    const [a, b] = await Promise.all([
      encryptPdf(PDF, 'cliente@ejemplo.com'),
      encryptPdf(PDF, 'cliente@ejemplo.com'),
    ]);
    assert.ok(!text(a).includes('cliente@ejemplo.com'));
    assert.notEqual(text(a), text(b));
  });

  it('rechaza lo que no es PDF y los que ya tienen contraseña', async () => {
    await assert.rejects(encryptPdf(new TextEncoder().encode('hola'), 'x@y.com'), PdfEncryptError);
    await assert.rejects(encryptPdf(PDF, ''), PdfEncryptError);
    const locked = await encryptPdf(PDF, 'cliente@ejemplo.com');
    await assert.rejects(encryptPdf(locked, 'otra@ejemplo.com'), /ya tiene contraseña/);
  });
});
