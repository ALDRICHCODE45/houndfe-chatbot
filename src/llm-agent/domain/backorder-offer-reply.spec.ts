import { parseBackorderOfferReply } from './backorder-offer-reply';

/**
 * natural-language T1 S4(b): the reply to the backorder offer («¿Quiere que
 * se lo apartemos en cuanto llegue?»). Only a clear yes / no / count / set-
 * aside phrase answers it; anything else (a question, a hesitation, a yes
 * with a question) is `null`, so the offer stays armed and the model answers.
 */
describe('parseBackorderOfferReply (S4b)', () => {
  it.each([
    ['sí', null],
    ['Si', null],
    ['sí, por favor', null],
    ['claro que sí', null],
    ['dale', null],
    ['si, apartamelo.', null],
    ['Apártamelo por favor', null],
    ['👍', null],
    // T4 corpus finding: two affirmatives together were held and then
    // answered by the closing route («¡Con gusto!»).
    ['ok va', null],
    ['Sí va', null],
    ['va, sí', null],
    ['sale pues', null],
    ['dale, sí porfa', null],
    ['Hola, ok, va', null],
    ['va, sí lo quiero', null],
    ['sí lo quiero, gracias', null],
    ['sí me lo quedo', null],
  ])('%j is a plain yes (count %j)', (text, quantity) => {
    expect(parseBackorderOfferReply(text)).toEqual({
      kind: 'accept',
      quantity,
    });
  });

  it.each([
    ['sí pero solo 2', 2],
    ['si pero nomas 2', 2],
    ['sí, pero que sean 3', 3],
    ['Si, 3 porfa', 3],
    ['sí, apártame 4 por favor', 4],
    ['va, dos', 2],
    ['quiero 4', 4],
    ['dame 2 piezas', 2],
    ['nada más una', 1],
    ['ok 10 bolsas', 10],
    ['Hola, sí, apártame 2', 2],
    ['sii, solo un par', 2],
  ])('%j is a yes with %i piece(s)', (text, quantity) => {
    expect(parseBackorderOfferReply(text)).toEqual({
      kind: 'accept',
      quantity,
    });
  });

  it.each([
    'no',
    'No, gracias',
    'mejor no',
    'ahorita no',
    'nel',
    '👎',
    'no quiero',
    'todavía no',
    // T4 corpus finding: went to the model with the offer still armed.
    'no, mejor no',
    'No, así déjalo',
    'no, así está bien, gracias',
  ])('%j declines', (text) => {
    expect(parseBackorderOfferReply(text)).toEqual({ kind: 'decline' });
  });

  it.each([
    'sí, ¿y cuándo llega?',
    'si y cuando llega',
    'déjame pensarlo',
    'dejame pensarlo y te aviso',
    '¿cuánto cuesta?',
    'sí pero ¿cuánto tarda?',
    'mmm no sé',
    'a lo mejor',
    'lo consulto con mi esposa',
    'dos o tres',
    'sí, pero el de 2 kg',
    'hola buenas, ¿y si llega antes me avisan?',
    'cuánto cuesta el envío',
    'mejor dame otra marca',
    'ok va, ¿y cuándo llega?',
    'va pero no sé cuántas',
    'ok no',
    'no lo quiero sí',
    'sí lo quiero pero ¿cuándo llega?',
    'no, mejor otro',
    '0',
    '1000',
    '',
  ])('%j answers nothing (the offer stays armed)', (text) => {
    expect(parseBackorderOfferReply(text)).toBeNull();
  });
});
