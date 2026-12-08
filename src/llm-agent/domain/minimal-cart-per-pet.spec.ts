import {
  asksOneForEachPet,
  asksPerPetPick,
  perPetAddedLead,
  perPetPresentationQuestion,
  perPetProductQuestion,
  petOptionsSections,
} from './minimal-cart-per-pet';
import { applyCustomerStyle, DEFAULT_CUSTOMER_STYLE } from './customer-style';

/** odd/tasks/audit-fixes.md T17 (S19): pure per-pet reading and copy. */
const LIVE = [
  '*Para Max:*',
  '• *[PRUEBA] Croquetas Raza Grande 18 kg*: Croquetas naturales. $1,599.00',
  '',
  '*Para Luna:*',
  'No tengo croquetas de cachorro de raza chica. La más cercana es para adulto de raza chica:',
  '• *[PRUEBA] Croquetas Raza Chica 18 kg*: Croquetas naturales. $199.00',
  '• *Pro Plan Adulto Razas Pequeñas*: Croquetas.',
  '   ◦ 1 kg $279.00',
  '   ◦ 3 kg $719.00',
  'Además, tengo Kong Mediano, pero está agotado.',
  '',
  '¿Cuáles te gustaría llevar?',
].join('\n');

describe('petOptionsSections', () => {
  it('reads each pet heading and the product bullets under it', () => {
    expect(petOptionsSections(LIVE)).toEqual([
      { pet: 'Max', productNames: ['[PRUEBA] Croquetas Raza Grande 18 kg'] },
      {
        pet: 'Luna',
        productNames: [
          '[PRUEBA] Croquetas Raza Chica 18 kg',
          'Pro Plan Adulto Razas Pequeñas',
        ],
      },
    ]);
  });

  it('a message without pet headings has no sections', () => {
    expect(
      petOptionsSections('Encontré estas opciones:\n• *Arena*: x $1.00'),
    ).toEqual([]);
    expect(petOptionsSections(null)).toEqual([]);
  });
});

describe('asksOneForEachPet', () => {
  const pets = ['Max', 'Luna'];
  it.each([
    'Me gustaria llevar las dos por favor.',
    'los dos',
    'ambas, por favor',
    'Ambos',
    'una para cada uno',
    'las de los dos',
    'quiero las 2',
    'una para Max y una para Luna',
  ])('«%s» is one per pet', (text) => {
    expect(asksOneForEachPet(text, pets)).toBe(true);
  });

  it.each([
    '¿cuánto cuestan las dos?',
    'no quiero las dos',
    'las dos de Luna',
    'dos de cada uno',
    'quiero la de Max',
    'la de raza chica',
  ])('«%s» is not', (text) => {
    expect(asksOneForEachPet(text, pets)).toBe(false);
  });
});

describe('per-pet copy', () => {
  const tu = { ...DEFAULT_CUSTOMER_STYLE, register: 'tu' as const };
  it('usted base and tú via customer-style', () => {
    const product = `${perPetAddedLead(['Max'])} ${perPetProductQuestion('Luna', ['A', 'B'])}`;
    expect(product).toBe(
      'Listo, le agregué lo de Max. Para Luna tengo dos opciones: A o B. ¿Cuál prefiere?',
    );
    expect(applyCustomerStyle(product, tu)).toBe(
      'Listo, te agregué lo de Max. Para Luna tengo dos opciones: A o B. ¿Cuál prefieres?',
    );
    expect(perPetAddedLead(['Max', 'Luna'])).toBe(
      'Listo, le agregué lo de Max y lo de Luna.',
    );
    expect(
      perPetPresentationQuestion('Luna', 'Pro Plan', [
        '1 kg',
        '3 kg',
        '7.5 kg',
      ]),
    ).toBe(
      'Para Luna tengo Pro Plan en tres presentaciones: 1 kg, 3 kg o 7.5 kg. ¿Cuál prefiere?',
    );
  });

  it('asksPerPetPick recognizes the question in both registers, nothing else', () => {
    const q = `${perPetAddedLead(['Max'])} ${perPetProductQuestion('Luna', ['A', 'B'])}`;
    expect(asksPerPetPick(q)).toBe(true);
    expect(asksPerPetPick(applyCustomerStyle(q, tu))).toBe(true);
    expect(
      asksPerPetPick(perPetPresentationQuestion('Luna', 'P', ['1 kg', '3 kg'])),
    ).toBe(true);
    expect(asksPerPetPick('¿Cuál prefieres?')).toBe(false);
    expect(asksPerPetPick(LIVE)).toBe(false);
    expect(asksPerPetPick(null)).toBe(false);
  });
});
