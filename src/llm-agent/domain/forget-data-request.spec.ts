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
});
