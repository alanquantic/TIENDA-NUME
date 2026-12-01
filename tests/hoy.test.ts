import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fechaEn, fechaLarga, mismaFecha, zonaValida, ZONA_PREDETERMINADA } from '../lib/hoy';
import { Universal } from '../lib/numerology';

const MX = 'America/Mexico_City';
const texto = ({ year, month, day }: { year: number; month: number; day: number }) => `${year}-${month}-${day}`;
// Horas de México (UTC-6).
const enMexico = (iso: string) => new Date(`${iso}-06:00`);

describe('hoy según dónde está la persona', () => {
  it('en México sigue siendo hoy después de las 6 pm', () => {
    for (const hora of ['17:59:59', '18:00:00', '23:59:59']) {
      assert.equal(texto(fechaEn(MX, enMexico(`2026-11-30T${hora}`))), '2026-11-30');
    }
    assert.equal(texto(fechaEn(MX, enMexico('2026-12-01T00:00:00'))), '2026-12-1');
  });

  it('cada lugar ve su propio día en el mismo instante', () => {
    const instante = enMexico('2026-11-30T18:30:00');
    assert.equal(texto(fechaEn('America/Los_Angeles', instante)), '2026-11-30');
    assert.equal(texto(fechaEn('America/Bogota', instante)), '2026-11-30');
    assert.equal(texto(fechaEn('Europe/Madrid', instante)), '2026-12-1');
  });

  it('una zona inválida o ausente cae en México', () => {
    assert.equal(zonaValida('Europe/Madrid'), 'Europe/Madrid');
    for (const mala of [null, undefined, '', 'Marte/Olimpo']) assert.equal(zonaValida(mala), ZONA_PREDETERMINADA);
  });

  it('sin zona usa el día del aparato; compara y escribe fechas', () => {
    const fecha = fechaEn(undefined, new Date(2026, 10, 30, 23, 59));
    assert.equal(texto(fecha), '2026-11-30');
    assert.equal(mismaFecha(fecha, { year: 2026, month: 11, day: 30 }), true);
    assert.equal(mismaFecha(fecha, { year: 2026, month: 12, day: 1 }), false);
    assert.equal(fechaLarga(fecha), '30 de noviembre de 2026');
  });

  it('la Energía Colectiva no se adelanta en fin de mes ni de año', () => {
    const universal = new Universal();
    const noche = fechaEn(MX, enMexico('2026-11-30T20:00:00'));
    assert.equal(universal.calcUniversalMonth(noche), 3);
    assert.equal(universal.calcUniversalDay(noche), 6);
    assert.equal(universal.calcUniversalYear(fechaEn(MX, enMexico('2026-12-31T23:59:59')).year), 1);
    assert.equal(universal.calcUniversalYear(fechaEn(MX, enMexico('2027-01-01T00:00:00')).year), 11);
  });
});
