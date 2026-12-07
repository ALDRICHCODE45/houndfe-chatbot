import type { CatalogItemResponse } from '../../chatbot-api/domain/dtos/catalog.dto';
import {
  CATALOG_ADD_QUESTION,
  CATALOG_CHOOSE_QUESTION,
  CATALOG_NARROWING_QUESTION,
  catalogPetLabel,
  catalogPlanForPet,
  classifyCatalogItem,
  contextSpeciesFromImageBlock,
  dropContextSpeciesContradictions,
  planCatalogOptions,
  renderCatalogOptions,
} from './minimal-catalog-options';
import { DEFAULT_CUSTOMER_STYLE, applyCustomerStyle } from './customer-style';

const pid = (n: number) =>
  `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const vid = (n: number) =>
  `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Stock = CatalogItemResponse['stock'];
const available: Stock = { status: 'available', quantity: 10 };
const agotado: Stock = { status: 'out_of_stock', quantity: 0 };

function item(
  n: number,
  over: Partial<CatalogItemResponse> & { name: string },
): CatalogItemResponse {
  return {
    productId: pid(n),
    brand: null,
    imageUrl: null,
    description: null,
    price: {
      priceCents: 10000,
      fromPriceCents: null,
      promoPriceCents: null,
      promotionEvaluationStatus: 'needs_human_review',
    },
    stock: available,
    packageInfo: { weightGrams: null, dimensions: null },
    variants: [],
    ...over,
  };
}

const usted = (text: string) =>
  applyCustomerStyle(text, DEFAULT_CUSTOMER_STYLE);
const tu = (text: string) =>
  applyCustomerStyle(text, { ...DEFAULT_CUSTOMER_STYLE, register: 'tu' });

// Production evidence (S13, 2026-11-17): "croquetas pedigree manejan?".
const dentastix = item(1, {
  name: 'Pedigree Dentastix Premios Dentales Perro Mediano 7 pzas',
  brand: 'Pedigree',
  description: 'Premios para la limpieza dental de su perro.',
  price: {
    priceCents: 8900,
    fromPriceCents: null,
    promoPriceCents: null,
    promotionEvaluationStatus: 'needs_human_review',
  },
});
const naturales = item(2, {
  name: '[PRUEBA] Croquetas Naturales sin Grano Salmón y Camote 2 kg',
  brand: 'Naturales',
  description: 'Croquetas para perros adultos de raza grande. Sin granos.',
  price: {
    priceCents: 45000,
    fromPriceCents: null,
    promoPriceCents: null,
    promotionEvaluationStatus: 'needs_human_review',
  },
});
const lata = item(3, {
  name: 'Pedigree Adulto Trozos de Res en Salsa Lata 375 g',
  brand: 'Pedigree',
  description: 'Alimento húmedo para perro adulto.',
  stock: agotado,
  price: {
    priceCents: 4900,
    fromPriceCents: null,
    promoPriceCents: null,
    promotionEvaluationStatus: 'needs_human_review',
  },
});

describe('classifyCatalogItem (S13b)', () => {
  const brands = [dentastix, naturales, lata];
  it('splits brand and type tokens and classifies each item', () => {
    expect(classifyCatalogItem('croquetas pedigree', dentastix, brands)).toBe(
      'brand_only',
    );
    expect(classifyCatalogItem('croquetas pedigree', naturales, brands)).toBe(
      'same_type',
    );
    expect(classifyCatalogItem('croquetas pedigree', lata, brands)).toBe(
      'brand_only',
    );
  });

  it('exact when every significant token is present (plural/accents folded) or backend match all', () => {
    const pedigreeCroquetas = item(4, {
      name: 'Croqueta Pedigree Adulto 4 kg',
      brand: 'Pedigree',
    });
    expect(
      classifyCatalogItem('croquetas pedigree', pedigreeCroquetas, [
        pedigreeCroquetas,
      ]),
    ).toBe('exact');
    expect(
      classifyCatalogItem(
        'croquetas pedigree',
        { ...dentastix, match: 'all' },
        brands,
      ),
    ).toBe('exact');
    expect(
      classifyCatalogItem('salmón', item(5, { name: 'Lata de salmon' }), []),
    ).toBe('exact');
  });

  it('a partial backend flag is never exact; no token at all is other', () => {
    const both = item(6, {
      name: 'Croquetas Pedigree',
      brand: 'Pedigree',
      match: 'partial',
    });
    expect(classifyCatalogItem('croquetas pedigree', both, [both])).not.toBe(
      'exact',
    );
    expect(
      classifyCatalogItem('croquetas pedigree', item(7, { name: 'Arena' }), []),
    ).toBe('other');
  });
});

describe('planCatalogOptions + renderCatalogOptions (S13)', () => {
  it('prod case: croquetas pedigree → other-brand croquetas first, Dentastix after, lata as agotado, exact closing', () => {
    const plan = planCatalogOptions('croquetas pedigree', [
      dentastix,
      naturales,
      lata,
    ]);
    expect(plan).not.toBeNull();
    const out = renderCatalogOptions([plan!], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.text).toBe(
      [
        'Croquetas Pedigree no tengo, pero tengo estas opciones:',
        '• *[PRUEBA] Croquetas Naturales sin Grano Salmón y Camote 2 kg* (de otra marca): Croquetas para perros adultos de raza grande. $450.00',
        '• *Pedigree Dentastix Premios Dentales Perro Mediano 7 pzas*: Premios para la limpieza dental de su perro. $89.00',
        'Además, tengo Pedigree Adulto Trozos de Res en Salsa Lata 375 g, pero está agotado.',
        '',
        '¿Cuál le gustaría llevar? Y si la que busca es Pedigree Adulto Trozos de Res en Salsa Lata 375 g, con gusto le averiguo cuándo nos vuelve a llegar.',
      ].join('\n'),
    );
    expect(
      out.text.startsWith(
        'Croquetas Pedigree no tengo, pero tengo estas opciones:',
      ),
    ).toBe(true);
    // Never promises Pedigree croquetas in the restock sentence.
    const closing = out.text.split('\n').at(-1)!;
    expect(closing.toLowerCase()).not.toContain('croquetas pedigree');
    expect(closing.toLowerCase()).not.toContain('croquetas de pedigree');
    expect(out.restockOffer).toEqual({
      productId: lata.productId,
      name: lata.name,
    });
    expect(out.shown.map((i) => i.productId)).toEqual([
      naturales.productId,
      dentastix.productId,
      lata.productId,
    ]);
  });

  it('exact matches open with «Encontré estas opciones:» and close with the plain question', () => {
    const a = item(10, {
      name: 'Nupec Cachorro Raza Pequeña 2 kg',
      brand: 'Nupec',
    });
    const b = item(11, {
      name: 'Nupec Cachorro Raza Grande 8 kg',
      brand: 'Nupec',
    });
    const plan = planCatalogOptions('nupec cachorro', [a, b])!;
    const out = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.text).toBe(
      [
        'Encontré estas opciones:',
        '• *Nupec Cachorro Raza Pequeña 2 kg*: $100.00',
        '• *Nupec Cachorro Raza Grande 8 kg*: $100.00',
        '',
        CATALOG_CHOOSE_QUESTION,
      ].join('\n'),
    );
    expect(out.restockOffer).toBeNull();
  });

  it('exact before same-type before brand-only; a same-brand item is not labelled de otra marca', () => {
    const brandOnly = item(20, {
      name: 'Pedigree Dentastix',
      brand: 'Pedigree',
    });
    const sameType = item(21, { name: 'Croquetas Ganador', brand: 'Ganador' });
    const exact = item(22, {
      name: 'Croquetas Pedigree Cachorro',
      brand: 'Pedigree',
    });
    const plan = planCatalogOptions('croquetas pedigree', [
      brandOnly,
      sameType,
      exact,
    ])!;
    const out = renderCatalogOptions([plan], {
      restockAvailable: false,
      style: usted,
    });
    expect(out.shown.map((i) => i.productId)).toEqual([
      exact.productId,
      sameType.productId,
      brandOnly.productId,
    ]);
    expect(out.text.split('\n')[0]).toBe('Encontré estas opciones:');
    expect(out.text).toContain('*Croquetas Ganador* (de otra marca)');
    expect(out.text).not.toContain(
      '*Croquetas Pedigree Cachorro* (de otra marca)',
    );
  });

  it('no brand requested → no «(de otra marca)» label', () => {
    const a = item(30, { name: 'Croquetas Ganador', brand: 'Ganador' });
    const plan = planCatalogOptions('croquetas para cachorro', [
      a,
      item(31, { name: 'Croquetas Cachorro Nupec', brand: 'Nupec' }),
    ])!;
    expect(
      renderCatalogOptions([plan], { restockAvailable: true, style: usted })
        .text,
    ).not.toContain('de otra marca');
  });

  it('brand-only is omitted when 3 better options exist; >3 relevant → fixed narrowing question', () => {
    const items = [
      item(40, { name: 'Pedigree Dentastix', brand: 'Pedigree' }),
      item(41, { name: 'Croquetas Ganador', brand: 'Ganador' }),
      item(42, { name: 'Croquetas Nupec', brand: 'Nupec' }),
      item(43, { name: 'Croquetas Hills', brand: 'Hills' }),
    ];
    const plan = planCatalogOptions('croquetas pedigree', items)!;
    const out = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.shown.map((i) => i.productId)).toEqual([
      pid(41),
      pid(42),
      pid(43),
    ]);
    expect(plan.moreResults).toBe(1);
    expect(out.text.endsWith(CATALOG_NARROWING_QUESTION)).toBe(true);
    expect(out.text).not.toContain(CATALOG_CHOOSE_QUESTION);
  });

  it('an agotado product never takes the place of an available one', () => {
    const items = [
      item(50, { name: 'Croquetas A', stock: agotado }),
      item(51, { name: 'Croquetas B' }),
      item(52, { name: 'Croquetas C' }),
      item(53, { name: 'Croquetas D' }),
    ];
    const plan = planCatalogOptions('croquetas', items)!;
    expect(
      renderCatalogOptions([plan], {
        restockAvailable: true,
        style: usted,
      }).shown.map((i) => i.productId),
    ).toEqual([pid(51), pid(52), pid(53)]);
  });

  it('only agotado + restock → «{nombre} está agotado. ¿Quiere que le pregunte al equipo cuándo vuelve a llegar?»', () => {
    const plan = planCatalogOptions('lata pedigree', [lata])!;
    const out = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.text).toBe(
      'Pedigree Adulto Trozos de Res en Salsa Lata 375 g está agotado. ¿Quiere que le pregunte al equipo cuándo vuelve a llegar?',
    );
    expect(out.restockOffer).toEqual({
      productId: lata.productId,
      name: lata.name,
    });
  });

  it('only agotado alternative + restock opens with what was asked and names the exact product', () => {
    const plan = planCatalogOptions('croquetas pedigree', [lata])!;
    const out = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.text).toBe(
      'Croquetas Pedigree no tengo.\n\nPedigree Adulto Trozos de Res en Salsa Lata 375 g está agotado. ¿Quiere que le pregunte al equipo cuándo vuelve a llegar?',
    );
  });

  it('restock not available → no restock promise, no offer', () => {
    const only = renderCatalogOptions(
      [planCatalogOptions('lata pedigree', [lata])!],
      { restockAvailable: false, style: usted },
    );
    expect(only.text).toBe(
      'Pedigree Adulto Trozos de Res en Salsa Lata 375 g está agotado.',
    );
    expect(only.restockOffer).toBeNull();
    const mixed = renderCatalogOptions(
      [planCatalogOptions('croquetas pedigree', [dentastix, naturales, lata])!],
      { restockAvailable: false, style: usted },
    );
    expect(mixed.text.endsWith(`\n\n${CATALOG_CHOOSE_QUESTION}`)).toBe(true);
    expect(mixed.text).not.toContain('averiguo');
    expect(mixed.text).toContain(
      'Además, tengo Pedigree Adulto Trozos de Res en Salsa Lata 375 g, pero está agotado.',
    );
    expect(mixed.restockOffer).toBeNull();
  });

  it('tú styling applies to the fixed copy only, never to product data', () => {
    const quirky = item(60, {
      name: 'Croquetas Revise Su carrito',
      description: 'Indique su talla.',
    });
    const gone = item(61, {
      name: 'Croquetas Pedigree Adulto 4 kg',
      stock: agotado,
    });
    const out = renderCatalogOptions(
      [planCatalogOptions('croquetas', [quirky, gone])!],
      { restockAvailable: true, style: tu },
    );
    expect(out.text).toContain(
      '*Croquetas Revise Su carrito*: Indique su talla.',
    );
    expect(out.text).toContain(
      '¿Cuál te gustaría llevar? Y si la que buscas es Croquetas Pedigree Adulto 4 kg, con gusto te averiguo cuándo nos vuelve a llegar.',
    );
    const onlyTu = renderCatalogOptions(
      [planCatalogOptions('lata pedigree', [lata])!],
      { restockAvailable: true, style: tu },
    );
    expect(onlyTu.text).toContain(
      '¿Quieres que le pregunte al equipo cuándo vuelve a llegar?',
    );
    const narrowTu = tu(CATALOG_NARROWING_QUESTION);
    expect(narrowTu).not.toBe(CATALOG_NARROWING_QUESTION);
    expect(narrowTu).toContain('buscas?');
  });

  it('variants: presentations with prices, agotado presentations marked; a fully agotado variant product names its presentations', () => {
    const mixed = item(70, {
      name: 'Croquetas Nupec Adulto',
      price: {
        priceCents: null,
        fromPriceCents: 20000,
        promoPriceCents: null,
        promotionEvaluationStatus: 'needs_human_review',
      },
      stock: agotado,
      variants: [
        {
          variantId: vid(1),
          name: '2 kg',
          option: null,
          value: null,
          priceCents: 20000,
          stock: available,
        },
        {
          variantId: vid(2),
          name: '8 kg',
          option: null,
          value: null,
          priceCents: 70000,
          stock: agotado,
        },
      ],
    });
    const gone = item(71, {
      name: 'Croquetas Ganador Cachorro',
      variants: [
        {
          variantId: vid(3),
          name: '4 kg',
          option: null,
          value: null,
          priceCents: 30000,
          stock: agotado,
        },
        {
          variantId: vid(4),
          name: '10 kg',
          option: null,
          value: null,
          priceCents: 60000,
          stock: agotado,
        },
      ],
    });
    const out = renderCatalogOptions(
      [planCatalogOptions('croquetas', [gone, mixed])!],
      { restockAvailable: true, style: usted },
    );
    expect(out.text).toBe(
      [
        'Encontré estas opciones:',
        // S4 (audit): several presentations, one per line.
        '• *Croquetas Nupec Adulto*:',
        '   ◦ 2 kg $200.00',
        '   ◦ 8 kg $700.00 (agotada)',
        'Además, tengo Croquetas Ganador Cachorro (4 kg y 10 kg), pero está agotado.',
        '',
        // Multi-presentation agotado has no single restock subject: no promise.
        CATALOG_CHOOSE_QUESTION,
      ].join('\n'),
    );
    expect(out.restockOffer).toBeNull();
    const single = item(72, {
      name: 'Croquetas Hills',
      variants: [
        {
          variantId: vid(5),
          name: '3 kg',
          option: null,
          value: null,
          priceCents: 50000,
          stock: agotado,
        },
      ],
    });
    expect(
      renderCatalogOptions([planCatalogOptions('croquetas hills', [single])!], {
        restockAvailable: true,
        style: usted,
      }).restockOffer,
    ).toEqual({
      productId: pid(72),
      variantId: vid(5),
      name: 'Croquetas Hills',
    });
  });

  it('one available option with a cart closes with the cart offer (a bare "sí" adds it), and then "sí" does not accept the restock', () => {
    const single = renderCatalogOptions(
      [planCatalogOptions('croquetas pedigree', [naturales, lata])!],
      { restockAvailable: true, style: usted, cartAvailable: true },
    );
    expect(single.text.split('\n').at(-1)).toBe(
      `${CATALOG_ADD_QUESTION} Y si la que busca es ${lata.name}, con gusto le averiguo cuándo nos vuelve a llegar.`,
    );
    expect(single.restockOffer).not.toBeNull();
    expect(single.restockAcceptsYes).toBe(false);
    expect(tu(CATALOG_ADD_QUESTION)).toBe('¿Te lo agrego al carrito?');
    const noCart = renderCatalogOptions(
      [planCatalogOptions('croquetas pedigree', [naturales, lata])!],
      { restockAvailable: true, style: usted },
    );
    expect(noCart.text).toContain(CATALOG_CHOOSE_QUESTION);
    expect(noCart.restockAcceptsYes).toBe(true);
    const several = renderCatalogOptions(
      [planCatalogOptions('croquetas pedigree', [dentastix, naturales, lata])!],
      { restockAvailable: true, style: usted, cartAvailable: true },
    );
    expect(several.text).toContain(CATALOG_CHOOSE_QUESTION);
    expect(several.restockAcceptsYes).toBe(true);
  });

  it('a product with many presentations lists 6 and counts the rest', () => {
    const many = item(85, {
      name: 'Croquetas Nupec',
      variants: Array.from({ length: 10 }, (_, i) => ({
        variantId: vid(100 + i),
        name: `P${i + 1}`,
        option: null,
        value: null,
        priceCents: 100,
        stock: available,
      })),
    });
    const text = renderCatalogOptions(
      [planCatalogOptions('croquetas', [many])!],
      { restockAvailable: false, style: usted },
    ).text;
    expect(text).toContain('   ◦ P6 $1.00\n   ◦ y 4 presentaciones más');
    expect(text).not.toContain('P7');
  });

  it('[S4 audit] a single presentation stays on the product line', () => {
    const one = item(87, {
      name: 'Croquetas Hills',
      variants: [
        {
          variantId: vid(120),
          name: '3 kg',
          option: null,
          value: null,
          priceCents: 50000,
          stock: available,
        },
      ],
    });
    const text = renderCatalogOptions(
      [planCatalogOptions('croquetas hills', [one])!],
      { restockAvailable: false, style: usted },
    ).text;
    expect(text).toContain('• *Croquetas Hills*: 3 kg $500.00');
    expect(text).not.toContain('◦');
  });

  it('[F4/S4] option amounts use money(): thousands separator, two decimals, no «MXN»', () => {
    const big = item(86, {
      name: 'Croquetas Nupec Adulto 15 kg',
      price: {
        priceCents: 125000,
        fromPriceCents: null,
        promoPriceCents: null,
        promotionEvaluationStatus: 'needs_human_review',
      },
    });
    const from = item(87, {
      name: 'Croquetas Nupec Senior',
      price: {
        priceCents: null,
        fromPriceCents: 1099950,
        promoPriceCents: null,
        promotionEvaluationStatus: 'needs_human_review',
      },
    });
    const sized = item(88, {
      name: 'Croquetas Nupec Cachorro',
      variants: [
        {
          variantId: vid(200),
          name: '20 kg',
          option: null,
          value: null,
          priceCents: 189900,
          stock: available,
        },
      ],
    });
    const text = renderCatalogOptions(
      [planCatalogOptions('croquetas nupec', [big, from, sized])!],
      { restockAvailable: false, style: usted },
    ).text;
    expect(text).toContain('• *Croquetas Nupec Adulto 15 kg*: $1,250.00');
    expect(text).toContain('• *Croquetas Nupec Senior*: desde $10,999.50');
    expect(text).toContain('• *Croquetas Nupec Cachorro*: 20 kg $1,899.00');
    expect(text).not.toContain('MXN');
  });

  it('no classifiable item, no token, or no item → null (the model answers as before)', () => {
    expect(planCatalogOptions('croquetas pedigree', [])).toBeNull();
    expect(
      planCatalogOptions('croquetas pedigree', [item(80, { name: 'Arena' })]),
    ).toBeNull();
    expect(
      planCatalogOptions('quiero de', [item(81, { name: 'Arena' })]),
    ).toBeNull();
  });

  it('several searches in one turn: one section each, products deduped, one closing', () => {
    const arena = item(90, {
      name: 'Arena para gato Cat Litter',
      brand: 'Cat Litter',
    });
    const out = renderCatalogOptions(
      [
        planCatalogOptions('croquetas pedigree', [dentastix, naturales, lata])!,
        planCatalogOptions('arena gato', [arena, naturales])!,
      ],
      { restockAvailable: true, style: usted },
    );
    expect(out.shown.map((i) => i.productId)).toEqual([
      naturales.productId,
      dentastix.productId,
      lata.productId,
      arena.productId,
    ]);
    // T15 (S17c): two sections with options close in plural.
    expect(out.text.match(/¿Cuáles le gustaría llevar\?/g)).toHaveLength(1);
    expect(out.text).not.toContain('¿Cuál le gustaría llevar?');
    expect(out.text).toContain(
      'Encontré estas opciones:\n• *Arena para gato Cat Litter*',
    );
  });
});

describe('S10/S13 contradiction class (life stage, species)', () => {
  const nupec = item(200, {
    name: 'Nupec Cachorro Razas Medianas y Grandes',
    brand: 'Nupec',
    description:
      'Alimento seco premium para cachorros de razas medianas y grandes.',
  });
  const adultos = item(201, {
    name: '[PRUEBA] Croquetas Naturales sin Grano Salmón y Camote para Perros Adultos de Raza Grande',
    brand: 'Naturales',
    description: 'Croquetas para perros adultos de raza grande.',
  });

  it('prod case: "croquetas para cachorro" offers only Nupec; the adult croquetas are not mentioned', () => {
    expect(
      classifyCatalogItem('croquetas para cachorro', adultos, [nupec, adultos]),
    ).toBe('contradicts');
    const plan = planCatalogOptions('croquetas para cachorro', [
      adultos,
      nupec,
    ])!;
    const out = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.shown.map((i) => i.productId)).toEqual([nupec.productId]);
    expect(out.text).toContain('*Nupec Cachorro Razas Medianas y Grandes*');
    expect(out.text).not.toContain('Naturales');
    expect(out.text).not.toContain('Adultos');
    expect(plan.moreResults).toBe(0);
  });

  it('contradicting items never count toward the 3 nor trigger the narrowing question', () => {
    const adult = (n: number) =>
      item(210 + n, { name: `Croquetas Adulto ${n}`, description: null });
    const plan = planCatalogOptions('croquetas cachorro', [
      adult(1),
      adult(2),
      adult(3),
      nupec,
      adult(4),
    ])!;
    expect(plan.options.map((o) => o.item.productId)).toEqual([
      nupec.productId,
    ]);
    expect(plan.moreResults).toBe(0);
    expect(
      renderCatalogOptions([plan], { restockAvailable: true, style: usted })
        .text,
    ).not.toContain(CATALOG_NARROWING_QUESTION);
  });

  it('only contradicting items → «{lo pedido} no tengo por ahora. ¿Quiere que le pregunte al equipo…?» and none of them listed (no false match)', () => {
    const plan = planCatalogOptions('croquetas para cachorro', [adultos]);
    expect(plan).not.toBeNull();
    const out = renderCatalogOptions([plan!], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.text).toBe(
      'Croquetas para cachorro no tengo por ahora. ¿Quiere que le pregunte al equipo si lo pueden conseguir, o le busco otra cosa?',
    );
    expect(out.shown).toEqual([]);
    expect(out.restockOffer).toBeNull();
  });

  it('"alimento para gato" excludes a dog product; accents, case and plural folded', () => {
    const dog = item(220, {
      name: 'Alimento Húmedo PERROS Res',
      description: 'Para perro adulto.',
    });
    const cat = item(221, { name: 'Alimento para Gato Salmón' });
    expect(classifyCatalogItem('alimento para gato', dog, [dog, cat])).toBe(
      'contradicts',
    );
    expect(classifyCatalogItem('Alimento para GATOS', dog, [dog, cat])).toBe(
      'contradicts',
    );
    expect(
      planCatalogOptions('alimento para gato', [dog, cat])!.options.map(
        (o) => o.item.productId,
      ),
    ).toEqual([cat.productId]);
  });

  it('other terms of each group: puppy/junior/kitten/gatito vs adult/senior/7+, canino/dog vs felino/cat', () => {
    const senior = item(230, { name: 'Croquetas Senior 7+ Pollo' });
    const sevenPlus = item(231, { name: 'Croquetas Pollo 7+' });
    expect(classifyCatalogItem('croquetas puppy', senior, [senior])).toBe(
      'contradicts',
    );
    expect(classifyCatalogItem('croquetas junior', sevenPlus, [])).toBe(
      'contradicts',
    );
    expect(
      classifyCatalogItem(
        'croquetas adulto',
        item(232, { name: 'Croquetas Kitten Pollo' }),
        [],
      ),
    ).toBe('contradicts');
    expect(
      classifyCatalogItem(
        'croquetas senior',
        item(233, { name: 'Croquetas Gatitos' }),
        [],
      ),
    ).toBe('contradicts');
    expect(
      classifyCatalogItem(
        'arena felino',
        item(234, { name: 'Arena Canina Dog' }),
        [],
      ),
    ).toBe('contradicts');
    expect(
      classifyCatalogItem(
        'collar canino',
        item(235, { name: 'Collar para Cat' }),
        [],
      ),
    ).toBe('contradicts');
  });

  it('an item mentioning both terms of a group is NOT a contradiction', () => {
    const both = item(240, { name: 'Shampoo para perro y gato' });
    expect(classifyCatalogItem('shampoo gato', both, [both])).not.toBe(
      'contradicts',
    );
    const stages = item(241, {
      name: 'Croquetas Pollo',
      description: 'Para cachorros y adultos.',
    });
    expect(classifyCatalogItem('croquetas cachorro', stages, [])).not.toBe(
      'contradicts',
    );
  });

  it('no stage or species term in the query → no exclusion', () => {
    expect(classifyCatalogItem('croquetas', adultos, [adultos])).not.toBe(
      'contradicts',
    );
    expect(
      planCatalogOptions('croquetas', [adultos, nupec])!.options,
    ).toHaveLength(1);
    expect(
      planCatalogOptions('croquetas naturales', [adultos])!.options,
    ).toHaveLength(1);
  });
});

describe('S13c follow-up (L31): opening, {lo pedido}, emoji', () => {
  const nupec = item(300, {
    name: 'Nupec Cachorro Razas Medianas y Grandes',
    brand: 'Nupec',
    description:
      'Alimento seco premium para cachorros de razas medianas y grandes.',
  });

  it('prod case: «croquetas para cachorro tienen?» + Nupec Cachorro (no "croquetas" in the name) → «Encontré estas opciones:»', () => {
    const plan = planCatalogOptions(
      'croquetas cachorro',
      [nupec],
      'croquetas para cachorro tienen?',
    )!;
    const out = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.text.split('\n')[0]).toBe('Encontré estas opciones:');
    expect(out.text).not.toContain('no tengo');
    // Same without the customer text (model query only).
    const fromQuery = renderCatalogOptions(
      [planCatalogOptions('croquetas para cachorro tienen?', [nupec])!],
      { restockAvailable: true, style: usted },
    );
    expect(fromQuery.text.split('\n')[0]).toBe('Encontré estas opciones:');
  });

  it('«alimento para gato» with cat products → «Encontré estas opciones:»', () => {
    // L33: species + type — a cat item must also carry a type word (food
    // words interchangeable), so the fixtures carry their food description.
    const plan = planCatalogOptions('alimento para gato', [
      item(310, {
        name: 'Inaba Churu Atún para Gato',
        brand: 'Inaba',
        description: 'Alimento complementario cremoso para gatos.',
      }),
      item(311, {
        name: 'Whiskas Gato Adulto Pollo',
        brand: 'Whiskas',
        description: 'Alimento húmedo para gatos adultos.',
      }),
    ])!;
    expect(
      renderCatalogOptions([plan], {
        restockAvailable: true,
        style: usted,
      }).text.split('\n')[0],
    ).toBe('Encontré estas opciones:');
  });

  it('a requested brand absent from every offered available option keeps «{lo pedido} no tengo, pero tengo estas opciones:»', () => {
    const plan = planCatalogOptions(
      'croquetas pedigree',
      [dentastix, naturales, lata],
      'croquetas pedigree manejan?',
    )!;
    expect(
      renderCatalogOptions([plan], {
        restockAvailable: true,
        style: usted,
      }).text.split('\n')[0],
    ).toBe('Croquetas Pedigree no tengo, pero tengo estas opciones:');
  });

  it('{lo pedido} comes from the customer words in order (connectors kept), falling back to the model query', () => {
    expect(
      planCatalogOptions(
        'croquetas cachorro',
        [nupec],
        'croquetas para cachorro tienen?',
      )!.requested,
    ).toBe('Croquetas para cachorro');
    const adult = item(320, {
      name: 'Croquetas Adulto Pollo',
      description: 'Para perro adulto.',
    });
    const deadEnd = renderCatalogOptions(
      [
        planCatalogOptions(
          'croquetas cachorro',
          [adult],
          'croquetas para cachorro tienen?',
        )!,
      ],
      { restockAvailable: true, style: usted },
    );
    expect(deadEnd.text).toBe(
      'Croquetas para cachorro no tengo por ahora. ¿Quiere que le pregunte al equipo si lo pueden conseguir, o le busco otra cosa?',
    );
    // Customer text that does not carry the query words → model query.
    expect(
      planCatalogOptions('croquetas cachorro', [nupec], 'sí, búsquelas')!
        .requested,
    ).toBe('Croquetas cachorro');
    expect(
      planCatalogOptions('croquetas pedigree', [dentastix, naturales], '')!
        .requested,
    ).toBe('Croquetas Pedigree');
  });

  const emojiCount = (text: string) =>
    (text.match(/\p{Extended_Pictographic}/gu) ?? []).length;

  it('emojis allowed → exactly one emoji appended to the closing; not allowed → none', () => {
    const plan = planCatalogOptions(
      'croquetas pedigree',
      [dentastix, naturales, lata],
      'croquetas pedigree manejan?😊',
    )!;
    const withEmoji = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
      emoji: true,
    });
    const closing = withEmoji.text.split('\n').at(-1)!;
    expect(closing).toMatch(/ \p{Extended_Pictographic}$/u);
    expect(emojiCount(withEmoji.text)).toBe(1);
    const without = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
      emoji: false,
    });
    expect(emojiCount(without.text)).toBe(0);
    expect(withEmoji.text.replace(/ \p{Extended_Pictographic}$/u, '')).toBe(
      without.text,
    );
  });
});

describe('L33: species groups and species + type requests', () => {
  // Production evidence (2026-11-17): «alimento para aves manejan?😊».
  const jaula = item(400, {
    name: 'Vision Jaula para Aves',
    brand: 'Vision',
    description: 'Jaula metálica para aves pequeñas.',
  });
  const tetra = item(401, {
    name: 'TetraMin Hojuelas para Peces Tropicales',
    brand: 'Tetra',
    description: 'Alimento en hojuelas para peces tropicales.',
  });
  const hills = item(402, {
    name: "Hill's Science Diet Felino Adult 7+",
    brand: "Hill's",
    description: 'Alimento seco para gatos sénior.',
  });
  const prodItems = [jaula, tetra, hills];

  it('an item naming only another species contradicts (ave, pez, felino); accents/case/plural folded', () => {
    expect(classifyCatalogItem('alimento para aves', tetra, prodItems)).toBe(
      'contradicts',
    );
    expect(classifyCatalogItem('alimento para AVES', hills, prodItems)).toBe(
      'contradicts',
    );
    expect(
      classifyCatalogItem(
        'comida para pájaros',
        item(403, { name: 'Alimento para Peces' }),
        [],
      ),
    ).toBe('contradicts');
    expect(
      classifyCatalogItem(
        'alimento para pez',
        item(404, { name: 'Mezcla de Semillas para Perico y Canario' }),
        [],
      ),
    ).toBe('contradicts');
  });

  it('every new group: roedor/hámster/cuyo, conejo, reptil/tortuga, bird/fish', () => {
    const cases: Array<[string, string]> = [
      ['alimento para hamster', 'Alimento para Conejos'],
      ['alimento para cuyo', 'Alimento para Tortugas'],
      ['alimento para conejo', 'Alimento para Roedores'],
      ['alimento para tortuga', 'Pellets para Hámster'],
      ['alimento para reptiles', 'Food for Birds'],
      ['alimento para roedores', 'Fish Food'],
      ['alimento para perro', 'Alimento para Canarios'],
      ['alimento para canario', 'Croquetas para Perro'],
    ];
    cases.forEach(([q, name], n) =>
      expect([q, classifyCatalogItem(q, item(410 + n, { name }), [])]).toEqual([
        q,
        'contradicts',
      ]),
    );
  });

  it('an item naming the requested species (even alongside others) does not contradict', () => {
    const shared = item(420, {
      name: 'Jaula para Aves y Roedores',
      description: null,
    });
    expect(classifyCatalogItem('jaula hámster', shared, [])).not.toBe(
      'contradicts',
    );
    expect(
      planCatalogOptions('jaula para hamster', [shared])!.options,
    ).toHaveLength(1);
  });

  it('species + type: a species-only item (the jaula for «alimento para aves») is never offered nor mentioned', () => {
    expect(classifyCatalogItem('alimento para aves', jaula, prodItems)).toBe(
      'mismatch',
    );
    const birdFood = item(430, {
      name: 'Alimento para Aves Mezcla Premium',
      brand: 'Vision',
    });
    const plan = planCatalogOptions('alimento para aves', [jaula, birdFood])!;
    const out = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.shown.map((i) => i.productId)).toEqual([birdFood.productId]);
    expect(out.text).not.toContain('Jaula');
  });

  it("prod case: jaula + TetraMin + Hill's for «alimento para aves manejan?😊» → dead end, nothing listed", () => {
    const plan = planCatalogOptions(
      'alimento aves',
      prodItems,
      'alimento para aves manejan?😊',
    );
    expect(plan).not.toBeNull();
    const out = renderCatalogOptions([plan!], {
      restockAvailable: true,
      style: tu,
      emoji: true,
    });
    expect(out.text).toBe(
      'Alimento para aves no tengo por ahora. ¿Quieres que le pregunte al equipo si lo pueden conseguir, o te busco otra cosa? 😊',
    );
    expect(out.shown).toEqual([]);
  });

  it('only a species-only item → dead end too (the model never gets the jaula to mention)', () => {
    const plan = planCatalogOptions('alimento para aves', [jaula]);
    expect(plan).not.toBeNull();
    expect(
      renderCatalogOptions([plan!], { restockAvailable: true, style: usted })
        .text,
    ).toBe(
      'Alimento para aves no tengo por ahora. ¿Quiere que le pregunte al equipo si lo pueden conseguir, o le busco otra cosa?',
    );
  });

  it('species alone (no type word) keeps species-only items: «algo para aves» still offers the jaula', () => {
    expect(
      planCatalogOptions('algo para aves', [jaula])!.options.map(
        (o) => o.item.productId,
      ),
    ).toEqual([jaula.productId]);
  });

  it('the species must be named: a food naming no species is not offered for «alimento para aves»', () => {
    const generic = item(440, { name: 'Alimento Mix Semillas Premium' });
    expect(classifyCatalogItem('alimento para aves', generic, [generic])).toBe(
      'mismatch',
    );
  });

  it('a requested brand exempts the species mention, not the type word', () => {
    const pedigree = item(450, {
      name: 'Croquetas Pedigree Adulto Pollo',
      brand: 'Pedigree',
    });
    const brandOnly = item(451, {
      name: 'Pedigree Correa Retráctil',
      brand: 'Pedigree',
    });
    const items = [pedigree, brandOnly];
    expect(
      classifyCatalogItem('croquetas pedigree para perro', pedigree, items),
    ).toBe('same_type');
    expect(
      classifyCatalogItem('croquetas pedigree para perro', brandOnly, items),
    ).toBe('mismatch');
  });

  it('food words are interchangeable for the type check: «croquetas para perro» keeps «Alimento seco para perros»', () => {
    const nupecAdulto = item(460, {
      name: 'Nupec Adulto Razas Medianas',
      brand: 'Nupec',
      description: 'Alimento seco para perros adultos.',
    });
    expect(
      planCatalogOptions('croquetas para perro', [nupecAdulto])!.options,
    ).toHaveLength(1);
  });

  it('«tiene alimento para gato?» keeps Whiskas and Cat Chow (descriptions say gatos / gatitos)', () => {
    const whiskas = item(470, {
      name: 'Whiskas Pouch Pollo 85 g',
      brand: 'Whiskas',
      description: 'Alimento húmedo para gatos adultos.',
    });
    const catChow = item(471, {
      name: 'Cat Chow Delimix',
      brand: 'Purina',
      description: 'Alimento completo para gatitos.',
    });
    const dog = item(472, {
      name: 'Alimento para Perro Adulto',
      description: null,
    });
    expect(
      planCatalogOptions(
        'alimento para gato',
        [whiskas, dog, catChow],
        'tiene alimento para gato?',
      )!.options.map((o) => o.item.productId),
    ).toEqual([whiskas.productId, catChow.productId]);
    // «gatitos» alone (no gato/cat word) still names the cat species.
    const kittenOnly = item(473, {
      name: 'Purina Croquetas Pollo',
      brand: 'Purina',
      description: 'Para gatitos.',
    });
    expect(
      planCatalogOptions('alimento para gato', [kittenOnly])!.options,
    ).toHaveLength(1);
  });
});

describe('S14: category name joins name/description/brand', () => {
  const cat = (id: string, name: string) => ({ id, name });
  const alpiste = item(500, {
    name: 'Alpiste 1 kg',
    category: cat('c-aves', 'Alimento para aves'),
  });
  const jaula = item(501, {
    name: 'Vision jaula para aves',
    brand: 'Vision',
    category: cat('c-jaulas', 'Jaulas y accesorios'),
  });

  it('«alimento para aves» + "Alpiste 1 kg" (no description) in «Alimento para aves» → offered with «Encontré estas opciones:»', () => {
    expect(classifyCatalogItem('alimento para aves', alpiste, [alpiste])).toBe(
      'exact',
    );
    const plan = planCatalogOptions('alimento aves', [jaula, alpiste])!;
    const out = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.shown.map((i) => i.productId)).toEqual([alpiste.productId]);
    expect(out.text.startsWith('Encontré estas opciones:')).toBe(true);
    expect(out.text).toContain('*Alpiste 1 kg*');
    expect(out.text).not.toContain('jaula');
  });

  it('"Vision jaula para aves" in «Jaulas y accesorios» → mismatch for «alimento para aves»', () => {
    expect(classifyCatalogItem('alimento para aves', jaula, [jaula])).toBe(
      'mismatch',
    );
  });

  it('«alimento para gato»: Inaba Churu in «Premios y snacks» is not offered as food, Whiskas in «Alimento para gato» is', () => {
    const inaba = item(510, {
      name: 'Inaba Churu Atún',
      brand: 'Inaba',
      description: 'Premio cremoso, alimento complementario para gatos.',
      category: cat('c-premios', 'Premios y snacks'),
    });
    const whiskas = item(511, {
      name: 'Whiskas Pouch Pollo 85 g',
      brand: 'Whiskas',
      category: cat('c-gato', 'Alimento para gato'),
    });
    const items = [inaba, whiskas];
    expect(classifyCatalogItem('alimento para gato', inaba, items)).toBe(
      'mismatch',
    );
    // A backend `match: 'all'` (category tokens matched) does not override a
    // category naming another type.
    expect(
      classifyCatalogItem(
        'alimento para gato',
        { ...inaba, match: 'all' },
        items,
      ),
    ).toBe('mismatch');
    expect(
      planCatalogOptions('alimento para gato', items)!.options.map(
        (o) => o.item.productId,
      ),
    ).toEqual([whiskas.productId]);
  });

  it('«croquetas para perro» + a name with no species in «Alimento para perro» → offered', () => {
    const nupec = item(520, {
      name: 'Nupec Adulto Razas Medianas 2 kg',
      brand: 'Nupec',
      category: cat('c-perro', 'Alimento para perro'),
    });
    expect(classifyCatalogItem('croquetas para perro', nupec, [nupec])).toBe(
      'same_type',
    );
    expect(
      planCatalogOptions('croquetas para perro', [nupec])!.options,
    ).toHaveLength(1);
  });

  it('a category naming another species contradicts', () => {
    const croquetas = item(530, {
      name: 'Croquetas Adulto Pollo 3 kg',
      category: cat('c-gato', 'Alimento para gato'),
    });
    expect(
      classifyCatalogItem('croquetas para perro', croquetas, [croquetas]),
    ).toBe('contradicts');
    const plan = planCatalogOptions('croquetas para perro', [croquetas])!;
    expect(plan.options).toEqual([]);
    expect(plan.contradicted).toBe(true);
  });

  it('a category naming the opposing life stage contradicts', () => {
    const adulto = item(540, {
      name: 'Nupec Razas Pequeñas',
      category: cat('c-adulto', 'Alimento perro adulto'),
    });
    expect(
      classifyCatalogItem('croquetas para cachorro', adulto, [adulto]),
    ).toBe('contradicts');
  });

  it('category null keeps the word behaviour (no category, no change)', () => {
    const bare = item(550, { name: 'Alpiste 1 kg', category: null });
    expect(classifyCatalogItem('alimento para aves', bare, [bare])).toBe(
      'mismatch',
    );
  });
});

describe('context species from the customer image (photo of cat food)', () => {
  // Live eval 2026-11-19 (image-no-match): «Croquetas para gato Felix 1 kg
  // atún» photo, search «Felix atún 1 kg», only dog food in the catalog.
  const nupec = item(600, {
    name: 'Nupec Adulto Razas Medianas 18 kg',
    brand: 'Nupec',
    description: 'Alimento seco para perro adulto.',
  });
  const proPlan = item(601, {
    name: 'Pro Plan Adulto Raza Mediana',
    brand: 'Pro Plan',
    category: { id: 'c-perro', name: 'Alimento para perros' },
  });
  const felix = item(602, {
    name: 'Felix Atún 1 kg',
    brand: 'Felix',
    description: 'Croquetas para gato sabor atún.',
  });
  const ASKED = '¿Tienen este? 😊';

  it('only dog items + context «gato» → no options, contradicted, dead end without «Perro»', () => {
    const plan = planCatalogOptions(
      'Felix atún 1 kg',
      [nupec, proPlan],
      ASKED,
      'gato',
    )!;
    expect(plan.options).toEqual([]);
    expect(plan.contradicted).toBe(true);
    expect(plan.requested).toBe('Felix atún para gato');
    const out = renderCatalogOptions([plan], {
      restockAvailable: true,
      style: usted,
    });
    expect(out.shown).toEqual([]);
    expect(out.text).toBe(
      'Felix atún para gato no tengo por ahora. ¿Quiere que le pregunte al equipo si lo pueden conseguir, o le busco otra cosa?',
    );
    expect(out.text).not.toMatch(/perro/i);
  });

  it('a cat item among dog items is still offered; dog items are dropped', () => {
    const plan = planCatalogOptions(
      'Felix atún 1 kg',
      [nupec, felix, proPlan],
      ASKED,
      'gato',
    )!;
    expect(plan.options.map((o) => o.item.productId)).toEqual([
      felix.productId,
    ]);
    expect(plan.contradicted).toBe(true);
  });

  it('without a context species the same search is unchanged (default off)', () => {
    expect(planCatalogOptions('Felix atún 1 kg', [nupec, proPlan], ASKED)).toBe(
      null,
    );
    expect(
      planCatalogOptions('Felix atún 1 kg', [nupec, felix], ASKED)!.options,
    ).toHaveLength(1);
  });

  it('a species named in q is never overridden by the context species', () => {
    const plan = planCatalogOptions(
      'croquetas para perro',
      [nupec, felix],
      undefined,
      'gato',
    )!;
    expect(plan.options.map((o) => o.item.productId)).toEqual([
      nupec.productId,
    ]);
    expect(plan.requested).not.toContain('gato');
  });

  it('the context species never adds stage stems (gatito does not make adult food contradict)', () => {
    const adultCat = item(603, {
      name: 'Felix Adulto Atún',
      brand: 'Felix',
      description: 'Para gato adulto.',
    });
    const plan = planCatalogOptions(
      'Felix atún',
      [adultCat],
      ASKED,
      'gatitos',
    )!;
    expect(plan.options.map((o) => o.item.productId)).toEqual([
      adultCat.productId,
    ]);
  });

  it('fallback filter drops only items contradicting the context species (and never when q names one)', () => {
    const plain = item(604, { name: 'Collar ajustable' });
    const all = [nupec, felix, plain];
    expect(dropContextSpeciesContradictions(all, 'Felix', 'gato')).toEqual([
      felix,
      plain,
    ]);
    expect(dropContextSpeciesContradictions(all, 'Felix', undefined)).toEqual(
      all,
    );
    expect(
      dropContextSpeciesContradictions(all, 'croquetas perro', 'gato'),
    ).toEqual(all);
  });

  describe('contextSpeciesFromImageBlock', () => {
    const block = (inner: string) =>
      `¿Tienen este? 😊\n[Imagen enviada por el cliente: ${inner}. Búsquedas sugeridas: "Felix atún 1 kg". Si no hay coincidencia exacta, ofrezca productos similares reales del catálogo (misma marca, mismo tipo de la misma especie o tamaño parecido) y aclare que no es el mismo.]`;

    it('reads the species of the first field of the image block', () => {
      expect(
        contextSpeciesFromImageBlock(
          block('croquetas para gato, marca Felix, 1 kg'),
        ),
      ).toBe('gato');
      expect(contextSpeciesFromImageBlock(block('croquetas para perro'))).toBe(
        'perro',
      );
    });

    it('is null without a block, without a species, or when the species only appears elsewhere', () => {
      expect(contextSpeciesFromImageBlock('croquetas para gato')).toBeNull();
      expect(
        contextSpeciesFromImageBlock(block('croquetas, marca Felix')),
      ).toBeNull();
      expect(
        contextSpeciesFromImageBlock(
          block('producto "Felix para gato", marca Felix'),
        ),
      ).toBeNull();
      expect(
        contextSpeciesFromImageBlock(block('croquetas para perro y gato')),
      ).toBeNull();
    });
  });
});

/**
 * odd/tasks/audit-fixes.md T15 (S17b): live E exploration 2026-12-07, «¿y
 * para Luna?» (Luna chiquita) listed «…Raza Grande 18 kg» next to «…Raza
 * Chica 18 kg». A breed size stated in the QUERY drops items whose name
 * states only the other size; «todas las razas», no size and mediana stay.
 */
describe('S17b breed-size relevance', () => {
  const croqueta = (n: number, name: string, priceCents: number) =>
    item(700 + n, {
      name,
      brand: 'Naturales',
      description: 'Croquetas naturales sin grano para perro.',
      price: {
        priceCents,
        fromPriceCents: null,
        promoPriceCents: null,
        promotionEvaluationStatus: 'needs_human_review',
      },
    });
  const grande = croqueta(
    1,
    '[PRUEBA] Croquetas Naturales Sin Grano de Salmón y Camote para Perros Adultos de Raza Grande 18 kg',
    159900,
  );
  const chica = croqueta(
    2,
    '[PRUEBA] Croquetas Naturales Sin Grano de Salmón y Camote para Perros Adultos de Raza Chica 18 kg',
    19900,
  );
  const todas = croqueta(
    3,
    'Croquetas Naturales para Perros Adultos de Todas las Razas 4 kg',
    49900,
  );
  const sinTalla = croqueta(
    4,
    'Croquetas Naturales para Perro Adulto 2 kg',
    29900,
  );
  const mediana = croqueta(
    5,
    'Croquetas Naturales para Perros Adultos de Raza Mediana 8 kg',
    79900,
  );
  const all = [grande, chica, todas, sinTalla, mediana];
  const names = (q: string) =>
    planCatalogOptions(q, all)?.options.map((o) => o.item.productId) ?? [];
  const classOf = (q: string, it: CatalogItemResponse) =>
    classifyCatalogItem(q, it, all);

  it('a small-breed query drops «Raza Grande» (chica/chico/pequeña/pequeño/mini/toy/small)', () => {
    for (const q of [
      'croquetas perro adulto raza chica',
      'croquetas perro raza chico',
      'croquetas perro pequeña',
      'croquetas perro raza pequeño',
      'croquetas perro mini',
      'croquetas perro toy',
      'croquetas perro small',
      'croquetas perros razas chicas',
    ]) {
      expect([q, classOf(q, grande)]).toEqual([q, 'contradicts']);
      expect([q, classOf(q, chica)]).not.toEqual([q, 'contradicts']);
    }
    expect(names('croquetas perro adulto raza chica')).not.toContain(
      grande.productId,
    );
    expect(names('croquetas perro adulto raza chica')).toContain(
      chica.productId,
    );
  });

  it('a large-breed query drops «Raza Chica» (grande/large/gigante/giant/maxi)', () => {
    for (const q of [
      'croquetas perro adulto raza grande',
      'croquetas perro large',
      'croquetas perro raza gigante',
      'croquetas perro giant',
      'croquetas perro maxi',
    ]) {
      expect([q, classOf(q, chica)]).toEqual([q, 'contradicts']);
      expect([q, classOf(q, grande)]).not.toEqual([q, 'contradicts']);
    }
    expect(names('croquetas perro adulto raza grande')).not.toContain(
      chica.productId,
    );
  });

  it('diminutives count as sizes (chiquita/chiquitita/pequeñita vs grandote)', () => {
    expect(names('croquetas perro chiquita')).not.toContain(grande.productId);
    expect(names('croquetas perro chiquita')).toContain(chica.productId);
    for (const q of [
      'croquetas perro chiquita',
      'croquetas perros chiquitos',
      'croquetas perro chiquitita',
      'croquetas perros chiquititos',
      'croquetas perro pequeñita',
      'croquetas perros pequeñitos',
    ]) {
      expect([q, classOf(q, grande)]).toEqual([q, 'contradicts']);
      expect([q, classOf(q, chica)]).not.toEqual([q, 'contradicts']);
      expect([q, classOf(q, mediana)]).not.toEqual([q, 'contradicts']);
    }
    for (const q of [
      'croquetas perro grandote',
      'croquetas perros grandotes',
      'croquetas perra grandota',
    ]) {
      expect([q, classOf(q, chica)]).toEqual([q, 'contradicts']);
      expect([q, classOf(q, grande)]).not.toEqual([q, 'contradicts']);
      expect([q, classOf(q, mediana)]).not.toEqual([q, 'contradicts']);
    }
  });

  it('«todas las razas» and items with no size stay for either size', () => {
    for (const q of ['croquetas perro raza chica', 'croquetas perro grande']) {
      expect(classOf(q, todas)).not.toBe('contradicts');
      expect(classOf(q, sinTalla)).not.toBe('contradicts');
    }
    const mixed = croqueta(
      6,
      'Croquetas Naturales Raza Chica y Grande 3 kg',
      1,
    );
    expect(classOf('croquetas perro chica', mixed)).not.toBe('contradicts');
  });

  it('no size in the query keeps both; mediana is neutral both ways', () => {
    expect(classOf('croquetas perro adulto', grande)).not.toBe('contradicts');
    expect(classOf('croquetas perro adulto', chica)).not.toBe('contradicts');
    expect(classOf('croquetas perro raza mediana', grande)).not.toBe(
      'contradicts',
    );
    expect(classOf('croquetas perro raza mediana', chica)).not.toBe(
      'contradicts',
    );
    expect(classOf('croquetas perro chica', mediana)).not.toBe('contradicts');
    expect(classOf('croquetas perro grande', mediana)).not.toBe('contradicts');
  });

  it('the size is read from the query, not from the customer text', () => {
    const plan = planCatalogOptions(
      'croquetas perro adulto',
      [grande, chica],
      'Max es grande y Luna es chiquita',
    );
    expect(plan?.options.map((o) => o.item.productId)).toEqual([
      grande.productId,
      chica.productId,
    ]);
  });

  it('a size word only in the description does not drop the item', () => {
    const describedGrande = croqueta(7, 'Croquetas Naturales Salmón 2 kg', 1);
    const withDescription = {
      ...describedGrande,
      description: 'Para perros adultos de raza grande.',
    };
    expect(
      classifyCatalogItem('croquetas perro chica', withDescription, [
        withDescription,
      ]),
    ).not.toBe('contradicts');
  });
});

/**
 * T15 (S17c): several named pets in one request. One search per pet with a
 * pet label renders one bold «*Para {pet}:*» section each and closes with
 * «¿Cuáles … gustaría llevar?»; a product valid for two pets appears under
 * each heading.
 */
describe('S17c per-pet catalog sections', () => {
  const croqueta = (n: number, name: string, variants = 0) =>
    item(800 + n, {
      name,
      brand: 'Naturales',
      variants: Array.from({ length: variants }, (_, i) => ({
        variantId: vid(800 + n * 10 + i),
        name: `${i + 1} kg`,
        option: 'Peso',
        value: `${i + 1} kg`,
        priceCents: 10000 * (i + 1),
        stock: available,
      })),
    });
  const grande = croqueta(
    1,
    'Croquetas Naturales Perro Adulto Raza Grande 18 kg',
  );
  const chica = croqueta(
    2,
    'Croquetas Naturales Perro Adulto Raza Chica 18 kg',
  );
  const cachorro = croqueta(
    3,
    'Croquetas Naturales Perro Cachorro Raza Chica 2 kg',
  );
  const todas = croqueta(
    4,
    'Croquetas Naturales Perro Adulto Todas las Razas 4 kg',
  );
  const forPet = (q: string, items: CatalogItemResponse[], pet?: string) => {
    const plan = planCatalogOptions(q, items);
    if (plan === null) throw new Error('plan');
    return pet === undefined ? plan : { ...plan, forPet: pet };
  };

  it('two labeled plans render two bold headings, each with its own product, and the plural closing (tú)', () => {
    const out = renderCatalogOptions(
      [
        forPet('croquetas perro adulto raza grande', [grande, chica], 'Max'),
        forPet(
          'croquetas perro cachorro raza chica',
          [grande, cachorro],
          'Luna',
        ),
      ],
      { restockAvailable: false, style: tu, cartAvailable: true },
    );
    expect(out.text).toBe(
      [
        '*Para Max:*\n• *Croquetas Naturales Perro Adulto Raza Grande 18 kg*: $100.00',
        '*Para Luna:*\n• *Croquetas Naturales Perro Cachorro Raza Chica 2 kg*: $100.00',
        '¿Cuáles te gustaría llevar?',
      ].join('\n\n'),
    );
    expect(out.text).not.toContain('¿Te lo agrego al carrito?');
    expect(out.shown.map((s) => s.productId)).toEqual([
      grande.productId,
      cachorro.productId,
    ]);
  });

  it('usted closing is «¿Cuáles le gustaría llevar?»', () => {
    const out = renderCatalogOptions(
      [
        forPet('croquetas perro adulto grande', [grande], 'Max'),
        forPet('croquetas perro adulto chica', [chica], 'Luna'),
      ],
      { restockAvailable: false, style: usted, cartAvailable: true },
    );
    expect(out.text.endsWith('\n\n¿Cuáles le gustaría llevar?')).toBe(true);
  });

  it('the same product valid for two pets appears under each heading (shown once)', () => {
    const out = renderCatalogOptions(
      [
        forPet('croquetas perro adulto', [todas], 'Max'),
        forPet('croquetas perro adulto', [todas], 'Luna'),
      ],
      { restockAvailable: false, style: tu, cartAvailable: true },
    );
    expect(out.text.split(todas.name).length - 1).toBe(2);
    expect(out.text).toContain('*Para Max:*');
    expect(out.text).toContain('*Para Luna:*');
    expect(out.text.endsWith('¿Cuáles te gustaría llevar?')).toBe(true);
    expect(out.shown.map((s) => s.productId)).toEqual([todas.productId]);
  });

  it('unlabeled plans keep cross-section dedup and no headings', () => {
    const out = renderCatalogOptions(
      [
        forPet('croquetas perro adulto', [todas]),
        forPet('croquetas perro adulto', [todas]),
      ],
      { restockAvailable: false, style: tu, cartAvailable: true },
    );
    expect(out.text.split(todas.name).length - 1).toBe(1);
    expect(out.text).not.toContain('*Para ');
  });

  it('a pet with several presentations still closes with the plural question', () => {
    const multi = croqueta(5, 'Croquetas Naturales Perro Adulto Raza Chica', 3);
    const out = renderCatalogOptions(
      [
        forPet('croquetas perro adulto grande', [grande], 'Max'),
        forPet('croquetas perro adulto chica', [multi], 'Luna'),
      ],
      { restockAvailable: false, style: tu, cartAvailable: true },
    );
    expect(out.text).toContain(
      '*Para Luna:*\n• *Croquetas Naturales Perro Adulto Raza Chica*:\n   ◦ 1 kg $100.00',
    );
    expect(out.text.endsWith('¿Cuáles te gustaría llevar?')).toBe(true);
  });
});

/**
 * T16 (S18b-S18d), live retest 2026-12-07: «Para Luna: Croquetas perro
 * cachorro raza pequeña no tengo.» echoed the model query and hid the adult
 * small-breed food; the closing «¿Te lo agrego al carrito?» said for nobody.
 */
describe('S18b-S18d per-pet empty sections, stage alternative and closing', () => {
  const croqueta = (n: number, name: string) =>
    item(900 + n, { name, brand: 'Naturales' });
  const grande = croqueta(
    1,
    'Croquetas Naturales Perro Adulto Raza Grande 18 kg',
  );
  const chica = croqueta(
    2,
    'Croquetas Naturales Perro Adulto Raza Chica 18 kg',
  );
  const cachorroChica = croqueta(
    3,
    'Croquetas Naturales Perro Cachorro Raza Chica 2 kg',
  );
  const chicaDos = croqueta(4, 'Croquetas Salmón Perro Adulto Raza Chica 4 kg');
  const petPlan = (q: string, items: CatalogItemResponse[], pet: string) => {
    const plan = planCatalogOptions(q, items);
    if (plan === null) throw new Error('plan');
    return catalogPlanForPet(plan, pet);
  };
  const LUNA_Q = 'croquetas perro cachorro raza pequeña';

  it('S18c: cachorro raza pequeña + only an adult Raza Chica → the alternative line and item under «*Para Luna:*» (tú)', () => {
    const out = renderCatalogOptions(
      [
        petPlan('croquetas perro adulto raza grande', [grande, chica], 'Max'),
        petPlan(LUNA_Q, [grande, chica], 'Luna'),
      ],
      { restockAvailable: false, style: tu, cartAvailable: true },
    );
    expect(out.text).toBe(
      [
        `*Para Max:*\n• *${grande.name}*: $100.00`,
        `*Para Luna:*\nNo tengo croquetas de cachorro de raza chica. La más cercana es para adulto de raza chica:\n• *${chica.name}*: $100.00`,
        '¿Cuáles te gustaría llevar?',
      ].join('\n\n'),
    );
    expect(out.shown.map((s) => s.productId)).toEqual([
      grande.productId,
      chica.productId,
    ]);
    expect(out.text).not.toContain('raza pequeña');
  });

  it('S18c: the alternative items are the plan options (registry/cart) only for a pet plan', () => {
    const plain = planCatalogOptions(LUNA_Q, [grande, chica]);
    expect(plain?.options).toEqual([]);
    const pet = petPlan(LUNA_Q, [grande, chica], 'Luna');
    expect(pet.options.map((o) => o.item.productId)).toEqual([chica.productId]);
    expect(pet.forPet).toBe('Luna');
  });

  it('S18c symmetric: adulto raza chica + only a puppy Raza Chica → «La más cercana es para cachorro de raza chica:»', () => {
    const out = renderCatalogOptions(
      [
        petPlan('croquetas perro adulto raza grande', [grande], 'Max'),
        petPlan(
          'croquetas perro adulto raza chica',
          [cachorroChica, grande],
          'Luna',
        ),
      ],
      { restockAvailable: false, style: tu, cartAvailable: true },
    );
    expect(out.text).toContain(
      `*Para Luna:*\nNo tengo croquetas de adulto de raza chica. La más cercana es para cachorro de raza chica:\n• *${cachorroChica.name}*`,
    );
  });

  it('S18b/S18d: nothing at all for Luna → «Por ahora no tengo …» (never the raw query) and «¿Te lo agrego al carrito para Max?»', () => {
    const plans = [
      petPlan('croquetas perro adulto raza grande', [grande], 'Max'),
      petPlan(LUNA_Q, [grande], 'Luna'),
    ];
    const out = renderCatalogOptions(plans, {
      restockAvailable: false,
      style: tu,
      cartAvailable: true,
    });
    expect(out.text).toBe(
      [
        `*Para Max:*\n• *${grande.name}*: $100.00`,
        '*Para Luna:*\nPor ahora no tengo croquetas de cachorro de raza chica para Luna.',
        '¿Te lo agrego al carrito para Max?',
      ].join('\n\n'),
    );
    expect(out.text).not.toContain('perro cachorro raza pequeña');
    expect(out.text).not.toContain('¿Te lo agrego al carrito?');
    const ustedOut = renderCatalogOptions(plans, {
      restockAvailable: false,
      style: usted,
      cartAvailable: true,
    });
    expect(
      ustedOut.text.endsWith('\n\n¿Se lo agrego al carrito para Max?'),
    ).toBe(true);
  });

  it('S18b: stage/size words only when the query stated them', () => {
    const out = renderCatalogOptions(
      [
        petPlan('croquetas perro adulto', [grande], 'Max'),
        petPlan('croquetas gato', [grande], 'Luna'),
      ],
      { restockAvailable: false, style: tu, cartAvailable: true },
    );
    expect(out.text).toContain(
      '*Para Luna:*\nPor ahora no tengo croquetas para Luna.',
    );
  });

  it('S18d: two items shown overall close in plural even when one pet has none', () => {
    const out = renderCatalogOptions(
      [
        petPlan('croquetas perro adulto raza chica', [chica, chicaDos], 'Max'),
        petPlan('croquetas perro cachorro raza grande', [chica], 'Luna'),
      ],
      { restockAvailable: false, style: tu, cartAvailable: true },
    );
    expect(out.text).toContain(
      '*Para Luna:*\nPor ahora no tengo croquetas de cachorro de raza grande para Luna.',
    );
    expect(out.text.endsWith('\n\n¿Cuáles te gustaría llevar?')).toBe(true);
  });

  it('S18b: every pet section empty → the lines plus one keep-talking question', () => {
    const out = renderCatalogOptions(
      [
        petPlan('croquetas perro adulto raza chica', [grande], 'Max'),
        petPlan(LUNA_Q, [grande], 'Luna'),
      ],
      { restockAvailable: false, style: tu, cartAvailable: true },
    );
    expect(out.text).toBe(
      [
        '*Para Max:*\nPor ahora no tengo croquetas de adulto de raza chica para Max.',
        '*Para Luna:*\nPor ahora no tengo croquetas de cachorro de raza chica para Luna.',
        '¿Quieres que le pregunte al equipo si lo pueden conseguir, o te busco otra cosa?',
      ].join('\n\n'),
    );
  });
});

describe('S17c catalogPetLabel (searchCatalog forPet validation)', () => {
  const said = ['Hola, tengo dos perritos, Max y Luna.', 'luna tiene 10 meses'];
  it('accepts a short name the customer used (case/accents folded)', () => {
    expect(catalogPetLabel('Max', said)).toBe('Max');
    expect(catalogPetLabel(' luna ', said)).toBe('Luna');
    expect(catalogPetLabel('Ñoño', ['mi perro Ñoño'])).toBe('Ñoño');
  });
  it('rejects names the customer never said, long text and markup', () => {
    expect(catalogPetLabel('Rocky', said)).toBeNull();
    expect(catalogPetLabel('Ma', said)).toBeNull();
    expect(catalogPetLabel('', said)).toBeNull();
    expect(catalogPetLabel('*Max*', said)).toBeNull();
    expect(catalogPetLabel('Max y Luna', said)).toBeNull();
    expect(catalogPetLabel('a'.repeat(30), ['a'.repeat(30)])).toBeNull();
    expect(catalogPetLabel(undefined, said)).toBeNull();
  });
});
