import type { BranchInfo } from '../../chatbot-api/domain/dtos/branch.dto';
import {
  STORE_LOCATION_OFFER,
  asksStoreInfo,
  statesStoreInfo,
  storeHoursReply,
  storeInfoFocus,
  storeLocationReply,
  todayHoursLine,
} from './store-info';

/**
 * natural-language T18 (S22a): «¿a qué hora me atienden?» got the whole
 * address block. Answer first what was asked: hours (with today's status)
 * then a short location line with the offer; «¿dónde están?» the address;
 * both (or neither, e.g. «¿puedo pasar a recoger?») the full block.
 */
const WEEKDAY = [
  { open: '09:00', close: '14:00' },
  { open: '16:00', close: '19:30' },
];
const BRANCH: BranchInfo = {
  name: 'Sucursal Centro',
  address: {
    addressLine1: 'Av. Insurgentes Sur 1458',
    addressLine2: 'Local 3',
    neighborhood: 'Del Valle Centro',
    municipality: 'Benito Juárez',
    state: 'Ciudad de México',
    postalCode: '03100',
    formatted:
      'Av. Insurgentes Sur 1458, Local 3, Del Valle Centro, Benito Juárez, Ciudad de México, C.P. 03100',
  },
  hours: {
    timeZone: 'America/Mexico_City',
    days: [
      ...(
        ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'] as const
      ).map((day) => ({
        day,
        label: day,
        closed: false,
        ranges: WEEKDAY,
      })),
      {
        day: 'SATURDAY' as const,
        label: 'Sábado',
        closed: false,
        ranges: [{ open: '09:00', close: '14:00' }],
      },
      { day: 'SUNDAY' as const, label: 'Domingo', closed: true, ranges: [] },
    ],
    summary:
      'Lunes a viernes: 09:00–14:00 y 16:00–19:30. Sábado: 09:00–14:00. Domingo: cerrado.',
  },
  location: { latitude: 19.37461, longitude: -99.17817 },
};
const HOURS_LINE =
  '*Horario:* Lunes a viernes: 09:00–14:00 y 16:00–19:30. Sábado: 09:00–14:00. Domingo: cerrado.';
// Mexico City is UTC-6 (no DST): 2026-12-09 is a Wednesday.
const at = (iso: string) => new Date(iso);

describe('storeInfoFocus (T18, S22a)', () => {
  it.each([
    '¿a qué hora me atienden?',
    '¿A qué hora abren?',
    '¿hasta qué hora están?',
    'a q hora cierran',
    '¿están abiertos hoy?',
    '¿abren el domingo?',
    '¿Cuál es su horario?',
  ])('«%s» → hours', (text) => {
    expect(storeInfoFocus(text)).toBe('hours');
  });

  it.each([
    '¿dónde están?',
    '¿Dónde están?',
    'donde quedan',
    '¿me pasa la dirección?',
    '¿cuál es su ubicación?',
  ])('«%s» → location', (text) => {
    expect(storeInfoFocus(text)).toBe('location');
  });

  it.each([
    '¿Dónde están y a qué hora abren?',
    'oye, ¿dónde quedan? ¿abres el domingo?',
    '¿puedo pasar a recoger?',
    'Hola',
  ])('«%s» → all (both, or neither)', (text) => {
    expect(storeInfoFocus(text)).toBe('all');
  });
});

describe('todayHoursLine (T18, S22a)', () => {
  it('a weekday before closing: today’s ranges', () => {
    expect(
      todayHoursLine(BRANCH.hours!, at('2026-12-09T17:00:00Z')), // Wed 11:00
    ).toBe('Hoy abrimos de 09:00 a 14:00 y de 16:00 a 19:30.');
  });

  it('after the last range: closed now, tomorrow’s first opening', () => {
    expect(
      todayHoursLine(BRANCH.hours!, at('2026-12-10T02:00:00Z')), // Wed 20:00
    ).toBe('Hoy ya cerramos; mañana abrimos a las 09:00.');
  });

  it('Saturday after closing: Sunday is closed, so no «mañana»', () => {
    expect(
      todayHoursLine(BRANCH.hours!, at('2026-12-12T21:00:00Z')), // Sat 15:00
    ).toBe('Hoy ya cerramos.');
  });

  it('a closed day: says so, with the next day’s opening', () => {
    expect(
      todayHoursLine(BRANCH.hours!, at('2026-12-13T18:00:00Z')), // Sun 12:00
    ).toBe('Hoy no abrimos; mañana abrimos a las 09:00.');
  });

  it('no structured days (only a summary): no line', () => {
    expect(
      todayHoursLine(
        { ...BRANCH.hours!, days: [] },
        at('2026-12-09T17:00:00Z'),
      ),
    ).toBeNull();
  });

  it('an unknown time zone: no line (never a wrong day)', () => {
    expect(
      todayHoursLine(
        { ...BRANCH.hours!, timeZone: 'Not/AZone' },
        at('2026-12-09T17:00:00Z'),
      ),
    ).toBeNull();
  });
});

describe('storeHoursReply / storeLocationReply (T18, S22a)', () => {
  it('hours first (today, then the week), then the short location line with the offer', () => {
    expect(storeHoursReply(BRANCH, at('2026-12-09T17:00:00Z'))).toEqual({
      text: [
        'Hoy abrimos de 09:00 a 14:00 y de 16:00 a 19:30.',
        HOURS_LINE,
        '',
        `Estamos en *Sucursal Centro*. ${STORE_LOCATION_OFFER}`,
      ].join('\n'),
      offersLocation: true,
    });
    expect(STORE_LOCATION_OFFER).toBe('¿Le comparto la ubicación?');
  });

  it('no address and no pin: hours only, nothing offered', () => {
    expect(
      storeHoursReply(
        { ...BRANCH, address: null, location: null },
        at('2026-12-09T17:00:00Z'),
      ),
    ).toEqual({
      text: [
        'Hoy abrimos de 09:00 a 14:00 y de 16:00 a 19:30.',
        HOURS_LINE,
      ].join('\n'),
      offersLocation: false,
    });
  });

  it('no hours: null (the caller keeps the full block)', () => {
    expect(
      storeHoursReply({ ...BRANCH, hours: null }, at('2026-12-09T17:00:00Z')),
    ).toBeNull();
  });

  it('location: the name and the address, no hours line', () => {
    expect(storeLocationReply(BRANCH, 'Nos encuentra en ')).toBe(
      'Nos encuentra en *Sucursal Centro*\nAv. Insurgentes Sur 1458, Local 3, Del Valle Centro, Benito Juárez, Ciudad de México, C.P. 03100',
    );
  });

  it('location without an address: null (the caller keeps the full block)', () => {
    expect(
      storeLocationReply({ ...BRANCH, address: null }, 'Nos encuentra en '),
    ).toBeNull();
  });
});

describe('asksStoreInfo / statesStoreInfo (T18, S22a, sim: answers from memory)', () => {
  it.each([
    '¿hasta qué hora están?',
    '¿dónde están y a qué hora abren?',
    '¿a qué hora me atienden?',
  ])('«%s» asks the store', (text) => {
    expect(asksStoreInfo(text)).toBe(true);
  });

  it.each([
    '¿a qué hora llega mi pedido?',
    '¿a qué hora es mi cita?',
    '¿a qué hora puedo pasar a pagar mi pedido?',
    'busco croquetas',
    'Mi dirección es Calle Bruno Traven 45, Coyoacán',
    'mi ubicación es esta',
  ])('«%s» does not', (text) => {
    expect(asksStoreInfo(text)).toBe(false);
  });

  it.each([
    'Mañana abrimos de 09:00 a 14:00.',
    '*Horario:* lunes a viernes',
    'Estamos en Av. Inventada 1',
    'Nuestra dirección es Calle Pino 12',
  ])('«%s» states store info', (text) => {
    expect(statesStoreInfo(text)).toBe(true);
  });

  it.each([
    'Con gusto, ¿qué producto busca?',
    'Sí, tenemos arena.',
    'Gracias, anoté su dirección.',
  ])('«%s» does not', (text) => {
    expect(statesStoreInfo(text)).toBe(false);
  });
});
