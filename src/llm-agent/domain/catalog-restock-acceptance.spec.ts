import { DEFAULT_CUSTOMER_STYLE, applyCustomerStyle } from './customer-style';
import {
  acceptsCatalogRestock,
  affirmativeWithQuantity,
  agotadoNamesShown,
  offersRestockOf,
  restockSearchQuery,
  restockWhichProductReply,
} from './catalog-restock-acceptance';

/** odd/tasks/audit-fixes.md T22 (S26, S26a). */
const AGOTADO = '[PRUEBA] Alimento para Peces Tropicales 100 g';
const OFFER = {
  productId: 'a0000000-0000-4000-8000-000000000002',
  name: AGOTADO,
  acceptsYes: true,
};

describe('acceptsCatalogRestock', () => {
  it.each([
    'Si, quisiera del alimento que esta agotado, quiero 2.',
    'sí',
    'Sí, por favor',
    'el que está agotado',
    'quiero la agotada',
    `¿Me avisas cuándo vuelve a llegar el ${AGOTADO}?`,
    'Quiero el alimento para peces tropicales de 100 g',
  ])('accepts «%s»', (text) => {
    expect(acceptsCatalogRestock(text, OFFER)).toBe(true);
  });

  it.each([
    'no',
    'no, gracias',
    'no, mejor el de 62 g',
    'quiero el de 62 g',
    'sí, el de 200 g',
    '¿el de 62 g también está agotado?',
    '¿cuándo llega mi pedido?',
    'avísame cuando llegue mi paquete',
    '¿tienes otra marca?',
    'gracias',
    '',
    // Review: stock mentioned while choosing another presentation/product.
    'como el de 62 g está agotado, dame el de 200 g',
    'ok, avísame cuando vuelva a llegar el atún',
    'dame el de 62 g',
    'avísame cuando llegue el atún',
    // No reference to the offered product: the model reads it.
    'sí, averígüeme cuándo llega',
    'ok, avísame cuando vuelva a llegar',
  ])('does not accept «%s»', (text) => {
    expect(acceptsCatalogRestock(text, OFFER)).toBe(false);
  });

  it('a bare yes does not accept when the closing also offered a cart add', () => {
    expect(acceptsCatalogRestock('sí', { ...OFFER, acceptsYes: false })).toBe(
      false,
    );
    // A «sí, …» may also answer the cart question: the model reads it.
    expect(
      acceptsCatalogRestock('sí, y avíseme cuando llegue la lata', {
        ...OFFER,
        acceptsYes: false,
      }),
    ).toBe(false);
    // Without the yes, an explicit reference to the agotado one accepts it.
    expect(
      acceptsCatalogRestock('el agotado', { ...OFFER, acceptsYes: false }),
    ).toBe(true);
  });

  it('non-string or oversized input is not an acceptance', () => {
    expect(acceptsCatalogRestock(undefined, OFFER)).toBe(false);
    expect(acceptsCatalogRestock(`agotado ${'x'.repeat(400)}`, OFFER)).toBe(
      false,
    );
  });
});

describe('agotadoNamesShown', () => {
  it('reads the agotado products of the live options message', () => {
    const text = [
      'Encontré estas opciones:',
      '• *TetraMin Hojuelas para Peces Tropicales*:',
      '   ◦ 28 g $119.00',
      `Además, tengo ${AGOTADO}, pero está agotado.`,
      '',
      `¿Cuál te gustaría llevar? Y si la que buscas es ${AGOTADO}, con gusto te averiguo cuándo nos vuelve a llegar.`,
    ].join('\n');
    expect(agotadoNamesShown(text)).toEqual([AGOTADO]);
  });

  it('reads «X está agotado.» lines and dedupes', () => {
    expect(
      agotadoNamesShown('Lata 375 g está agotado.\nLata 375 g está agotado.'),
    ).toEqual(['Lata 375 g']);
    expect(agotadoNamesShown('Hola')).toEqual([]);
  });
});

describe('restockSearchQuery', () => {
  it('keeps only the product name of a restock question', () => {
    expect(
      restockSearchQuery(`¿Me avisas cuándo vuelve a llegar el ${AGOTADO}?`),
    ).toBe(AGOTADO);
    expect(restockSearchQuery('avísame cuando llegue la lata de res')).toBe(
      'lata de res',
    );
  });
});

describe('restockWhichProductReply', () => {
  const tu = { ...DEFAULT_CUSTOMER_STYLE, register: 'tu' as const };

  it('names the agotado products shown (usted base, tú via existing pairs)', () => {
    const reply = restockWhichProductReply([AGOTADO]);
    expect(reply).toBe(
      `¿Me confirma cuál producto es? Tengo agotado «${AGOTADO}», con gusto le averiguo cuándo nos vuelve a llegar.`,
    );
    expect(applyCustomerStyle(reply!, tu)).toBe(
      `¿Me confirmas cuál producto es? Tengo agotado «${AGOTADO}», con gusto te averiguo cuándo nos vuelve a llegar.`,
    );
  });

  it('lists several names and returns null without names', () => {
    expect(restockWhichProductReply(['A', 'B'])).toBe(
      '¿Me confirma cuál producto es? Tengo agotados «A» y «B», con gusto le averiguo cuándo nos vuelve a llegar.',
    );
    expect(restockWhichProductReply([])).toBeNull();
  });
});

/** odd/tasks/audit-fixes.md T24 (S27, S30). */
describe('affirmativeWithQuantity', () => {
  it.each<[string, number]>([
    ['Sí, por favor, quisiera 2.', 2],
    ['sí, quiero 2', 2],
    ['sí, serían 3', 3],
    ['Sí, 2', 2],
    ['si 2 por favor', 2],
    ['Claro, quiero dos', 2],
    ['siii, me gustaría 4 piezas, gracias', 4],
    ['sí, quiero 1', 1],
    ['Sí, quiero uno', 1],
    ['ok, serían 999', 999],
  ])('«%s» → %i', (text, count) => {
    expect(affirmativeWithQuantity(text)).toBe(count);
  });

  it.each([
    'sí',
    'Si por favor.',
    'no, gracias',
    'no, quiero 2',
    '¿cuánto tarda?',
    'sí, ¿quiero 2?',
    'sí, pero el de 200 g',
    'sí, quiero 2 del de 200 g',
    'quiero 2',
    'sí, quiero 1000',
    'sí, quiero 0',
    'sí, quiero 2 kg',
    '',
  ])('«%s» → null', (text) => {
    expect(affirmativeWithQuantity(text)).toBeNull();
  });

  it('acceptsCatalogRestock takes an affirmative with a quantity as a yes', () => {
    expect(acceptsCatalogRestock('Sí, por favor, quisiera 2.', OFFER)).toBe(
      true,
    );
    // The closing also asked the cart question: the model reads it.
    expect(
      acceptsCatalogRestock('Sí, por favor, quisiera 2.', {
        ...OFFER,
        acceptsYes: false,
      }),
    ).toBe(false);
  });
});

describe('offersRestockOf', () => {
  it.each([
    `${AGOTADO} está agotado. ¿Quieres que le pregunte al equipo cuándo vuelve a llegar?`,
    `Por ahora no tenemos «${AGOTADO}» 😕. ¿Quiere que consulte si hay una fecha estimada de reposición?`,
    `Además, tengo ${AGOTADO}, pero está agotado.\n¿Cuál te gustaría llevar? Y si la que buscas es ${AGOTADO}, con gusto te averiguo cuándo nos vuelve a llegar.`,
  ])('an offer naming the product: «%s»', (text) => {
    expect(offersRestockOf(text, AGOTADO)).toBe(true);
  });

  it.each([
    'El atún está agotado. ¿Quieres que le pregunte al equipo cuándo vuelve a llegar?',
    `${AGOTADO} está agotado.`,
    `Tengo ${AGOTADO} a $89.00. ¿Te lo agrego?`,
    `¿Quieres que le pregunte al equipo por ${AGOTADO}?`,
    '',
  ])('not an offer of that product: «%s»', (text) => {
    expect(offersRestockOf(text, AGOTADO)).toBe(false);
  });
});
