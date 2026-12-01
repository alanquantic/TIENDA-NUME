import { randomBytes } from 'node:crypto';
import qpdfFactory from '@neslinesli93/qpdf-wasm';

// Cifra un PDF con contraseña (AES-256) usando qpdf compilado a WebAssembly:
// conserva páginas, enlaces y fuentes tal cual. Solo servidor (Node).

// El paquete solo tipa el uso en navegador; en Node localiza su .wasm sin ayuda.
type Qpdf = {
  FS: { writeFile(path: string, data: Uint8Array): void; readFile(path: string): Uint8Array };
  callMain(args: string[]): number;
};
const createQpdf = qpdfFactory as unknown as (options: { noInitialRun: boolean }) => Promise<Qpdf>;

/**
 * Corre qpdf una vez. Cada corrida usa su propia instancia: el programa termina
 * con `exit` y no se puede reutilizar. Ese `exit` también cambia
 * `process.exitCode`, así que se deja como estaba.
 */
async function runQpdf(pdf: Uint8Array, args: string[]): Promise<{ code: number; qpdf: Qpdf }> {
  const exitCode = process.exitCode;
  try {
    const qpdf = await createQpdf({ noInitialRun: true });
    qpdf.FS.writeFile('/in.pdf', pdf);
    return { code: qpdf.callMain(args), qpdf };
  } finally {
    process.exitCode = exitCode;
  }
}

export class PdfEncryptError extends Error {}

function assertPdf(pdf: Uint8Array) {
  if (Buffer.from(pdf.subarray(0, 5)).toString('latin1') !== '%PDF-') {
    throw new PdfEncryptError('El archivo no es un PDF.');
  }
}

/**
 * Copia del PDF que solo abre con `password`. Se puede leer, imprimir y anotar
 * (Adobe Acrobat, Vista Previa); no se puede editar ni copiar el texto. Ojo:
 * GoodNotes no importa PDF con contraseña. La contraseña de dueño es aleatoria
 * y no se guarda.
 */
export async function encryptPdf(pdf: Uint8Array, password: string): Promise<Uint8Array> {
  assertPdf(pdf);
  if (!password) throw new PdfEncryptError('Falta la contraseña del PDF.');

  const { code, qpdf } = await runQpdf(pdf, [
    '--encrypt', password, randomBytes(24).toString('hex'), '256',
    '--extract=n', '--modify=annotate', '--print=full', '--',
    '/in.pdf', '/out.pdf',
  ]);
  // 0 = bien; 3 = bien con avisos (detalles menores que qpdf repara).
  if (code !== 0 && code !== 3) {
    throw new PdfEncryptError(
      Buffer.from(pdf).includes('/Encrypt')
        ? 'El PDF ya tiene contraseña. Sube la versión sin contraseña.'
        : 'No se pudo proteger el PDF. Revisa que el archivo no esté dañado.',
    );
  }
  const out = qpdf.FS.readFile('/out.pdf');
  assertPdf(out);
  return out;
}
