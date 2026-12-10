import {
  isRestockRequest,
  namesPresentation,
  requestedAgotadoPresentation,
} from './restock-request-intent';

describe('isRestockRequest (natural-language T6, S7)', () => {
  // Live eval 2026-12-08: restock.request phrasings whose agotado
  // presentation got «¿Cuál le gustaría llevar?» instead of the restock ask.
  it.each([
    '¿Cuándo les llega el Pro Plan de 15 kg? avísenme porfa',
    'oigan, ¿pueden conseguirme las Hill’s de gato esterilizado de 3.2 kilos?',
    'Busco Dog Chow cachorro raza pequeña, si no hay ¿me avisan cuando haya?',
    'Hola, ¿me pueden pedir el Kong Classic grande? lo necesito para mi perro',
    '¿Van a volver a tener el Pro Plan de 15 kilos?',
    'Quisiera encargar el alimento Hills de 3.2 kg que no tienen',
    'Necesito Pro Plan mediana 15 kg, ¿lo pueden traer?',
    'Hola buenas, el Dog Chow de cachorro sale agotado, ¿cuándo vuelve?',
    'Quiero pedir que me consigan el Kong Classic Grande',
    'Oigan ¿no les ha llegado el dog chow de cachorro? me interesa, avísenme',
    '¿Se puede encargar el Pro Plan de 15 kg? Me urge para la próxima semana',
    'cuando surtan dog chow cachorro me avisas',
  ])('%j asks for a restock', (text) => {
    expect(isRestockRequest(text)).toBe(true);
  });

  it.each([
    'quiero pedir 2 bolsas de Pro Plan',
    '¿tienen Pro Plan de 15 kg?',
    'hola, ¿cuánto cuesta el Kong grande?',
    '¿cuándo llega mi pedido?',
    '¿para cuándo llega lo que encargué?',
    'quiero hacer mi pedido',
    '¿me lo pueden traer a mi casa?',
  ])('%j is not a restock request', (text) => {
    expect(isRestockRequest(text)).toBe(false);
  });
});

describe('namesPresentation', () => {
  it.each([
    ['¿Van a volver a tener el Pro Plan de 15 kilos?', '15 kg', true],
    ['Pro Plan de 15kg porfa', '15 kg', true],
    ['las Hill’s de 3.2 kilos', '3.2 kg', true],
    ['el Kong Classic grande', 'Grande', true],
    ['el Pro Plan de 3 kg', '15 kg', false],
    ['el Pro Plan de 1.5 kg', '15 kg', false],
    ['el Kong mediano', 'Grande', false],
  ])('%j names %j: %s', (text, label, expected) => {
    expect(namesPresentation(text, label)).toBe(expected);
  });
});

describe('requestedAgotadoPresentation', () => {
  const option = (
    productId: string,
    variants: Array<[string, string, string]>,
  ) => ({
    item: {
      productId,
      variants: variants.map(([variantId, name]) => ({ variantId, name })),
    },
    availability: {
      status: variants.every(([, , status]) => status === 'out_of_stock')
        ? 'out_of_stock'
        : 'available',
      variants: variants.map(([variantId, , status]) => ({
        variantId,
        status,
      })),
    },
  });
  const proPlan = option('p1', [
    ['v3', '3 kg', 'out_of_stock'],
    ['v15', '15 kg', 'out_of_stock'],
  ]);
  const kong = option('p2', [
    ['k1', 'Chico', 'out_of_stock'],
    ['k3', 'Grande', 'out_of_stock'],
  ]);
  const partial = option('p3', [
    ['h1', '1.6 kg', 'available'],
    ['h3', '3.2 kg', 'out_of_stock'],
  ]);

  it('the one agotado presentation the message names', () => {
    expect(
      requestedAgotadoPresentation([proPlan, kong], 'el Pro Plan de 15 kilos'),
    ).toEqual({ productId: 'p1', variantId: 'v15' });
  });

  it('reads the presentation value, or the name without the product prefix', () => {
    const prefixed = {
      item: {
        productId: 'p9',
        name: 'Croquetas Pro Plan',
        variants: [
          { variantId: 'a', name: 'Croquetas Pro Plan 3 kg' },
          { variantId: 'b', name: 'Croquetas Pro Plan 15 kg' },
        ],
      },
      availability: {
        status: 'out_of_stock',
        variants: [
          { variantId: 'a', status: 'out_of_stock' },
          { variantId: 'b', status: 'out_of_stock' },
        ],
      },
    };
    expect(
      requestedAgotadoPresentation([prefixed], 'avísenme del de 15 kg'),
    ).toEqual({
      productId: 'p9',
      variantId: 'b',
    });
    const valued = {
      ...prefixed,
      item: {
        ...prefixed.item,
        variants: [
          { variantId: 'a', name: 'X', value: '3 kg' },
          { variantId: 'b', name: 'Y', value: '15 kg' },
        ],
      },
    };
    expect(requestedAgotadoPresentation([valued], 'el de 15 kilos')).toEqual({
      productId: 'p9',
      variantId: 'b',
    });
  });

  // natural-language T7 (S8): a presentation is judged on its own; its
  // siblings in stock no longer hide it (the backend restocks per variant).
  it('the agotado presentation of a partly stocked product the message names', () => {
    expect(
      requestedAgotadoPresentation([partial], 'el Hills de 3.2 kg'),
    ).toEqual({ productId: 'p3', variantId: 'h3' });
  });

  it('existing behavior: a presentation in stock named is never a subject', () => {
    expect(
      requestedAgotadoPresentation([partial], 'el Hills de 1.6 kg'),
    ).toBeNull();
  });

  it('none named, or two agotado named: null', () => {
    expect(requestedAgotadoPresentation([proPlan], 'el Pro Plan')).toBeNull();
    expect(
      requestedAgotadoPresentation(
        [proPlan, kong],
        'el Pro Plan de 15 kg y el Kong grande',
      ),
    ).toBeNull();
  });
});
