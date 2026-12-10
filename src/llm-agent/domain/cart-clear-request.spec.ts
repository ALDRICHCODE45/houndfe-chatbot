import {
  isAddAvailableAccept,
  isClearCartRequest,
  isKeepCartRequest,
} from './cart-clear-request';

/** natural-language T21 (S24b, S24c): the whole-cart classifiers. */
describe('isClearCartRequest', () => {
  it.each([
    'vacíame el carrito',
    'vacia el carrito',
    'borra todo el carrito',
    'quita todo',
    'Oye, vacía mi carrito porfa',
    'elimina todo lo del carrito',
    'limpia mi carrito',
    'ya no quiero nada del carrito',
    'mejor vacíame el carrito',
  ])('%j is a clear request', (text) => {
    expect(isClearCartRequest(text)).toBe(true);
  });

  it.each([
    'quita todo lo demás',
    'quita todo menos las croquetas',
    'solo deja las croquetas',
    'quita uno',
    'quita el collar',
    'no vacíes el carrito',
    'borra mis datos',
    '¿qué tengo en el carrito?',
    'quita todo el pollo y deja la arena',
  ])('%j is not', (text) => {
    expect(isClearCartRequest(text)).toBe(false);
  });
});

describe('isKeepCartRequest', () => {
  it.each([
    'guárdamelo para mañana',
    '¿me guardas el carrito para mañana?',
    'déjamelo guardado, mañana lo pido',
    '¿cuánto tiempo dura mi carrito?',
  ])('%j asks how long the cart is kept', (text) => {
    expect(isKeepCartRequest(text)).toBe(true);
  });

  it.each(['guárdame unas croquetas', 'guárdamelo', '¿me lo apartan?'])(
    '%j is not (a product hold or no cart/later word)',
    (text) => {
      expect(isKeepCartRequest(text)).toBe(false);
    },
  );
});

describe('isAddAvailableAccept', () => {
  it.each(['sí, agrégalas', 'sí, agrégalos porfa', 'va, ponlas', 'sí, las 3'])(
    '%j accepts the available quantity',
    (text) => {
      expect(isAddAvailableAccept(text)).toBe(true);
    },
  );

  it.each(['sí, pero mejor 2', 'no', '¿y cuándo llegan las otras?'])(
    '%j does not',
    (text) => {
      expect(isAddAvailableAccept(text)).toBe(false);
    },
  );
});
