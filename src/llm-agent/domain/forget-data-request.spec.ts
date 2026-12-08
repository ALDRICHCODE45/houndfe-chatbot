import { isForgetDataRequest } from './forget-data-request';

describe('isForgetDataRequest (natural-language T1 S4(a), T4)', () => {
  it.each([
    'olvida mis datos',
    'borra mis datos por favor',
    'Quiero que borren toda mi información',
    'no, borra mis datos',
    // S4(a): asks the confirmation (never deletes by itself).
    'borra mis datos de la tarjeta',
  ])('%j asks to forget the data', (text) => {
    expect(isForgetDataRequest(text)).toBe(true);
  });

  // T4 corpus finding: a negated request matched the profile-signal phrasing
  // («borr… mis datos») and asked the forget confirmation.
  it.each([
    'no borres mis datos, porfa',
    'No borren mis datos',
    'no me elimines mis datos',
    'no olvides mis datos de contacto',
    'borra mis datos de entrega y usa esta dirección',
    'se me olvidó decirte que es para un gato',
  ])('%j is not a forget request', (text) => {
    expect(isForgetDataRequest(text)).toBe(false);
  });

  // T6 (S7): live eval 2026-12-08 phrasings that reached the model (which
  // called talkToHuman or forgetPet) instead of the forget confirmation.
  it.each([
    'bórrame de su sistema, ya no quiero que tengan mis datos',
    'no quiero que guarden mis datos, bórrenlos',
    'ya no quiero que tengan mi info, bórrala',
    'Borra todo lo que sepas de mí',
    'Elimina todo lo que tengan de mí',
    'sáquenme de su base de datos',
  ])('T6: %j asks the forget confirmation', (text) => {
    expect(isForgetDataRequest(text)).toBe(true);
  });

  // T6: nearby messages that are not a request to forget the profile.
  it.each([
    '¿se borran mis datos si cancelo el pedido?',
    '¿Ustedes guardan mis datos? ¿para qué los usan?',
    'Borra el último mensaje, me equivoqué',
    'olvida lo que te dije del perro grande, es mediano',
    'Bórrale el pollo a la lista, mejor salmón',
    'borra las croquetas del carrito',
    'no borres nada de lo que sabes de mí',
  ])('T6: %j is not a forget request', (text) => {
    expect(isForgetDataRequest(text)).toBe(false);
  });
});
