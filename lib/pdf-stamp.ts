import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

// Marca personal al pie de cada página: identifica de quién es la copia si se
// comparte. Solo servidor (Node).

const SIZE = 6.5;
const MARGIN = 7;

/** "Copia personal de ana@ejemplo.com · Pedido NUME-1042" */
export function stampText(email: string, orderNumber: string): string {
  // La fuente estándar del PDF no tiene todos los símbolos: lo raro se cambia por "?".
  const safe = (value: string) => value.replace(/[^\x20-\x7e]/g, '?');
  return `Copia personal de ${safe(email)} · Pedido ${safe(orderNumber)}`;
}

/**
 * Escribe `text` al pie de todas las páginas. En las hojas dobles (apaisadas) va
 * en cada mitad, para que no se pierda al imprimir o recortar una sola. Lleva un
 * fondo blanco tenue: en página blanca no se nota y en las de color se lee.
 */
export async function stampPdf(pdf: Uint8Array, text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (const page of doc.getPages()) {
    const box = page.getCropBox();
    const halves = box.width > box.height * 1.2 ? 2 : 1;
    const width = box.width / halves;
    const fit = Math.min(SIZE, (SIZE * (width - 2 * MARGIN)) / font.widthOfTextAtSize(text, SIZE));
    const textWidth = font.widthOfTextAtSize(text, fit);

    for (let half = 0; half < halves; half++) {
      const x = box.x + width * half + (width - textWidth) / 2;
      const y = box.y + MARGIN;
      page.drawRectangle({
        x: x - 4,
        y: y - 2.5,
        width: textWidth + 8,
        height: fit + 3,
        color: rgb(1, 1, 1),
        opacity: 0.6,
      });
      page.drawText(text, { x, y, size: fit, font, color: rgb(0.36, 0.32, 0.42) });
    }
  }

  return doc.save();
}
