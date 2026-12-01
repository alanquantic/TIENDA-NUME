import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { encryptPdf } from '../lib/pdf-encrypt';
import { stampPdf, stampText } from '../lib/pdf-stamp';

async function blank(sizes: [number, number][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  sizes.forEach((size) => doc.addPage(size));
  return doc.save();
}

/** Veces que se escribe un texto (Tj) en el documento. */
function drawnTexts(pdf: Uint8Array): number {
  const raw = Buffer.from(pdf);
  let count = 0;
  for (const match of raw.toString('latin1').matchAll(/stream\r?\n/g)) {
    const start = match.index! + match[0].length;
    const end = raw.indexOf('endstream', start);
    try {
      count += (inflateSync(raw.subarray(start, end)).toString('latin1').match(/ Tj/g) ?? []).length;
    } catch {
      // No es un flujo comprimido.
    }
  }
  return count;
}

describe('marca personal', () => {
  it('identifica correo y pedido, sin símbolos que la fuente no tenga', () => {
    assert.equal(stampText('ana@ejemplo.com', 'NUME-1042'), 'Copia personal de ana@ejemplo.com · Pedido NUME-1042');
    assert.equal(stampText('añá🙂@x.mx', 'N-1'), 'Copia personal de a????@x.mx · Pedido N-1');
  });

  it('marca todas las páginas; las hojas dobles, en cada mitad', async () => {
    const pdf = await blank([[567, 737], [1134, 737], [1134, 737]]);
    const out = await stampPdf(pdf, stampText('ana@ejemplo.com', 'NUME-1042'));
    assert.equal((await PDFDocument.load(out)).getPageCount(), 3);
    assert.equal(drawnTexts(out), 1 + 2 + 2);
  });

  it('un correo muy largo cabe en la página', async () => {
    const pdf = await blank([[200, 300]]);
    await assert.doesNotReject(stampPdf(pdf, stampText(`${'a'.repeat(120)}@ejemplo.com`, 'NUME-1042')));
  });

  it('la copia marcada se puede cifrar', async () => {
    const stamped = await stampPdf(await blank([[567, 737]]), stampText('ana@ejemplo.com', 'NUME-1042'));
    const locked = Buffer.from(await encryptPdf(stamped, 'ana@ejemplo.com')).toString('latin1');
    assert.match(locked, /\/AESV3/);
  });
});
