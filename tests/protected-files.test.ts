import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  eventsOf,
  filterGrants,
  grantCountries,
  grantState,
  summarizeGrants,
  type ProtectedGrantRow,
} from '../lib/admin/protected-grants';
import { renderDownloadPage } from '../lib/download-page';
import { renderOrderConfirmation, type OrderEmailData } from '../lib/email-templates';
import {
  attachmentHeader,
  deviceFrom,
  downloadEvents,
  downloadFileName,
  isProtectedUrl,
  maskEmail,
  orderCanDownload,
  pdfPasswordFor,
  protectedKey,
  protectedUrl,
  remainingDownloads,
} from '../lib/protected-files';

describe('archivos protegidos', () => {
  it('distingue el archivo privado del público', () => {
    assert.equal(isProtectedUrl('https://cdn.tienda.test/tienda/files/a.pdf'), false);
    assert.equal(isProtectedUrl(null), false);
    assert.equal(protectedKey(protectedUrl('tienda/protegidos/x.pdf')), 'tienda/protegidos/x.pdf');
    assert.equal(protectedKey('https://x.test/a.pdf'), null);
  });

  it('la contraseña es el correo en minúsculas y sin espacios', () => {
    assert.equal(pdfPasswordFor('  Maria.Lopez@Gmail.COM '), 'maria.lopez@gmail.com');
  });

  it('enmascara el correo en la página de descarga', () => {
    assert.equal(maskEmail('Maria.Lopez@gmail.com'), 'm•••z@gmail.com');
    assert.equal(maskEmail('yo@x.mx'), 'y•••@x.mx');
    assert.equal(maskEmail('raro'), '•••');
  });

  it('solo descargan los pedidos cobrados', () => {
    assert.deepEqual(
      ['pending', 'paid', 'fulfilled', 'partially_refunded', 'refunded', 'cancelled'].filter(orderCanDownload),
      ['paid', 'fulfilled', 'partially_refunded'],
    );
  });

  it('cuenta lo que queda', () => {
    assert.equal(remainingDownloads(2, 5), 3);
    assert.equal(remainingDownloads(7, 5), 0);
    assert.equal(remainingDownloads(7, null), null);
  });

  it('lee las descargas de su permiso, la más reciente primero', () => {
    const metadata = {
      downloads: [
        { grant: 'g1', at: '2026-12-01T10:00:00.000Z', country: 'MX', device: 'iPhone' },
        { grant: 'g2', at: '2026-12-01T11:00:00.000Z', country: 'MX', device: 'Android' },
        { grant: 'g1', at: '2026-12-02T10:00:00.000Z', country: 'CO', device: 'Computadora' },
        null,
      ],
    };
    assert.deepEqual(downloadEvents(metadata, 'g1').map((e) => e.country), ['CO', 'MX']);
    assert.deepEqual(downloadEvents(null, 'g1'), []);
    assert.deepEqual(downloadEvents({ downloads: 'x' }, 'g1'), []);
  });

  it('reconoce el tipo de aparato', () => {
    assert.equal(deviceFrom('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'iPhone');
    assert.equal(deviceFrom('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile'), 'Android');
    assert.equal(deviceFrom('Mozilla/5.0 (Linux; Android 14; SM-X700)'), 'Tableta');
    assert.equal(deviceFrom('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'Computadora');
    assert.equal(deviceFrom(null), 'Otro');
  });

  it('el archivo se guarda con un nombre limpio', () => {
    assert.equal(downloadFileName('Agenda Numerológica 2027'), 'Agenda Numerológica 2027.pdf');
    assert.equal(downloadFileName('agenda "2027"/x.PDF'), 'agenda 2027 x.pdf');
    assert.equal(
      attachmentHeader('Agenda Numerológica 2027.pdf'),
      'attachment; filename="Agenda Numerologica 2027.pdf"; filename*=UTF-8\'\'Agenda%20Numerol%C3%B3gica%202027.pdf',
    );
  });
});

const grantRow = (over: Partial<ProtectedGrantRow> = {}): ProtectedGrantRow => ({
  id: 'g1', used: 0, limit: 5, createdAt: new Date('2026-12-01T00:00:00Z'), fileName: 'Agenda', productId: 'p1',
  productName: 'Agenda 2027 PDF', orderId: 'o1', orderNumber: 'NUME-1', orderStatus: 'paid', email: 'Ana@Ejemplo.com',
  firstName: 'Ána', lastName: 'García', itemMetadata: {}, ...over,
});

describe('panel de descargas', () => {
  it('clasifica y resume', () => {
    const rows = [grantRow(), grantRow({ id: 'g2', used: 2 }), grantRow({ id: 'g3', used: 5 })];
    assert.deepEqual(rows.map(grantState), ['sin-descargar', 'con-descargas', 'en-el-limite']);
    assert.deepEqual(summarizeGrants(rows), { copies: 3, downloads: 7, never: 1, atLimit: 1 });
  });

  it('busca por correo, pedido o nombre sin importar acentos ni mayúsculas', () => {
    const rows = [grantRow(), grantRow({ id: 'g2', email: 'otra@x.mx', orderNumber: 'NUME-2', firstName: 'Luz', productId: 'p2' })];
    assert.deepEqual(filterGrants(rows, { q: 'ana garcia' }).map((r) => r.id), ['g1']);
    assert.deepEqual(filterGrants(rows, { q: 'ANA@EJEMPLO' }).map((r) => r.id), ['g1']);
    assert.deepEqual(filterGrants(rows, { q: 'nume-2' }).map((r) => r.id), ['g2']);
    assert.deepEqual(filterGrants(rows, { producto: 'p2' }).map((r) => r.id), ['g2']);
    assert.deepEqual(filterGrants(rows, { estado: 'en-el-limite' }), []);
  });

  it('junta los países de sus descargas', () => {
    const row = grantRow({
      itemMetadata: { downloads: [
        { grant: 'g1', at: '2026-12-01T10:00:00Z', country: 'MX', device: 'iPhone' },
        { grant: 'g1', at: '2026-12-02T10:00:00Z', country: 'CO', device: 'iPhone' },
        { grant: 'g1', at: '2026-12-03T10:00:00Z', country: 'MX', device: 'iPhone' },
      ] },
    });
    assert.deepEqual(grantCountries(eventsOf(row)), ['MX', 'CO']);
  });
});

describe('página y correo de descarga', () => {
  const data = { productName: 'Agenda <2027>', orderNumber: 'NUME-1', maskedEmail: 'a•••a@ejemplo.com', remaining: 4, limit: 5 };

  it('explica la contraseña, lo que queda y no revela el correo', () => {
    const html = renderDownloadPage(data);
    assert.match(html, /Te quedan <strong>4 descargas<\/strong> de 5/);
    assert.match(html, /<form method="post"/);
    assert.ok(html.includes('Agenda &lt;2027&gt;'));
    assert.ok(html.includes('noindex'));
  });

  it('bloqueada no muestra el botón', () => {
    const html = renderDownloadPage({ ...data, remaining: 0, blocked: 'Se alcanzó el máximo de descargas.' });
    assert.ok(!html.includes('<form'));
    assert.ok(html.includes('Se alcanzó el máximo de descargas.'));
  });

  it('el correo de compra trae la contraseña solo si el archivo está protegido', () => {
    const order: OrderEmailData = {
      number: 'NUME-1', customerName: 'Ana', customerEmail: 'ana@ejemplo.com', customerPhone: null, currency: 'MXN',
      items: [], subtotalAmount: '790.00', discountAmount: '0.00', discountCode: null, shippingAmount: '0.00',
      taxAmount: '0.00', totalAmount: '790.00', requiresShipping: false, shippingMethod: null, shippingAddress: null,
      downloads: [{ name: 'Agenda', url: 'https://t.test/api/descargas/x', password: 'ana@ejemplo.com', limit: 5 }],
    };
    const { html } = renderOrderConfirmation(order);
    assert.ok(html.includes('Tu contraseña para abrir el archivo es tu correo'));
    assert.ok(html.includes('hasta <strong>5 veces</strong>'));
    const normal = renderOrderConfirmation({ ...order, downloads: [{ name: 'PDF', url: 'https://t.test/x' }] });
    assert.ok(!normal.html.includes('contraseña'));
  });
});
