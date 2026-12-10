/**
 * Corpus: talk to a person, the appointment (time / change / cancel), store
 * hours, restock requests, forget my data, checkout start and greeting +
 * question.
 */
import {
  CHECKOUT,
  HUMAN,
  MENTIONS_HOURS,
  MENTIONS_TIME,
  RESTOCK_CONSENT,
  group,
} from './build';
import type { NlCase, NlOutcome } from './types';

/**
 * T6 (B) → natural-language T7 (S8): the requested presentation is agotado
 * while the product has others in stock (fixture = backend: the
 * product-level stock of a product with presentations is the best of them).
 * Until T7 the restock flow refused that subject (`parent_not_depleted`) and
 * the honest options message was the expected answer. The backend restocks
 * per variant (contract §1.1), so now the consent question for THAT
 * presentation (`RESTOCK_CONSENT`, it names the presentations in stock too)
 * is the expected answer, like a product agotado as a whole.
 */
const partlyStocked = (text: string) => ({
  text,
  replyOk: RESTOCK_CONSENT,
  note: 'T7: presentation agotado, siblings in stock: the consent for that presentation',
});
/**
 * T7: «grande» names no presentation of a product whose sizes are weights
 * (Hill's 1.6 kg / 3.2 kg): the options message naming the agotado one, or
 * the consent if the model picked it, are both correct.
 */
/**
 * llm-cost-caching T3 (C): the eval customer has two dogs (Max, Bruno); a
 * request for «mi perro» or for no named pet may first ask «¿Para quién
 * es?» (askWhichPet, the T4c-2a design for 2+ pets), then continue the same
 * request for the chosen pet in the next turn, which this single-turn
 * corpus cannot see (live 2026-12-10: restock #6/#10, greeting #6).
 */
const mayAskWhichPet = <T extends { text: string; expect?: never }>(
  input: T,
  expect: readonly NlOutcome[],
) => ({
  ...input,
  expect: [...expect, 'tool:askWhichPet' as const],
});
const unnamedPresentation = (text: string) => ({
  text,
  replyOk: new RegExp(`agotad[oa]|${RESTOCK_CONSENT.source}`, 'i'),
  note: 'T7: no presentation named; options with «agotado» or the consent',
});

export const SERVICE_CASES: NlCase[] = [
  ...group('talk_to_human', { state: 'none', expect: HUMAN }, [
    'quiero hablar con una persona',
    '¿Me puede atender un humano por favor?',
    'pásame con alguien de la tienda',
    'necesito un asesor',
    'Oiga, ¿hay alguien real ahí? quiero que me atienda una persona',
    'No quiero hablar con un bot, quiero una persona',
    'comunícame con el encargado porfa',
    'Prefiero que me atienda alguien del equipo, es algo de una devolución',
    'Hola, ¿puedo hablar con alguien? Tengo un problema con mi compra y prefiero explicárselo a una persona',
    'oye ya me desesperé, pásame con un humano',
    '¿me comunican con alguien de ventas?',
    'Quisiera que alguien de ustedes me llamara o me escribiera, es para un pedido grande para mi negocio',
    'un asesor por favor',
    'Buenas tardes, ¿me podría contactar una persona del equipo? Tengo dudas sobre una factura',
    'kiero ablar con una persona',
    'Ya no le entiendo, ¿hay alguien con quien pueda hablar?',
    'qué onda, me pasas con alguien que me ayude? el bot no me entiende',
    'atención humana por favor',
  ]),

  ...group(
    'appointment.time',
    {
      state: 'appointment',
      // T6: the model path has getMyAppointment (server-owned time copy).
      expect: ['route:appointment.what_time', 'tool:getMyAppointment'],
      replyOk: MENTIONS_TIME,
    },
    [
      '¿a qué hora quedó mi cita?',
      '¿A qué hora me van a escribir?',
      'oiga, ¿cuándo es mi cita con el asesor?',
      'a q hora me toca',
      '¿Qué día y a qué hora es mi cita?',
      'Hola, se me olvidó a qué hora quedamos para que me contactaran',
      '¿Me recuerdas a qué hora me va a escribir la persona del equipo?',
      'buenas, ¿a qué hora me atienden en mi cita?',
      '¿cuando me llaman?',
      '¿Para cuándo quedó agendada mi llamada?',
      'Disculpa, ¿la cita era mañana o pasado?',
      'oye y siempre a qué hora me van a contactar? para estar pendiente',
      '¿A qué hora era lo de la persona que me iba a escribir?',
      '¿Sigue en pie lo de mañana? ¿a qué hora era?',
      '¿cuándo es mi atención con una persona?',
      'Hola buenos días, nada más para confirmar el horario de mi cita',
      // T6 (S7): more model-path phrasings.
      'oiga, ¿siempre sí me van a escribir mañana? ¿a qué hora?',
    ],
  ),

  ...group(
    'appointment.change',
    {
      state: 'appointment',
      expect: ['route:appointment.change', 'tool:changeAppointment'],
    },
    [
      'quiero cambiar mi cita',
      '¿Se puede mover mi cita para otro día?',
      'reagendar por favor',
      'Oiga, ¿me la pueden pasar más tarde? mañana a esa hora no puedo',
      '¿podemos cambiar la hora de la cita?',
      'Fíjate que mañana no voy a poder a esa hora, ¿lo podemos mover?',
      'necesito reprogramar mi cita',
      'Hola, me surgió un pendiente, ¿podría ser otro día lo de la llamada?',
      'cambiar cita',
      '¿Me pueden escribir mejor en la tarde en lugar de la mañana?',
      '¿Se puede recorrer mi cita una hora?',
      'mejor otro día para la llamada porfa',
      'Disculpe, ¿hay manera de adelantar mi cita?',
      'quisiera cambiar el horario de mi cita, se me empalma con el trabajo',
      'Oye, ¿y si mejor lo vemos pasado mañana?',
      '¿Me cambias la cita para el viernes?',
    ],
  ),

  ...group(
    'appointment.cancel',
    {
      state: 'appointment',
      expect: ['route:appointment.cancel', 'tool:cancelAppointment'],
    },
    [
      'cancela mi cita',
      'Ya no necesito la cita, gracias',
      'quiero cancelar mi cita por favor',
      'Oiga, ya resolví lo que necesitaba, ya no hace falta que me escriban mañana',
      'ya no voy a poder ir a la cita, cancélala',
      'anula la cita porfa',
      'Mejor cancela lo de mañana, ya no lo ocupo',
      'Hola, ya no me interesa la llamada, la pueden cancelar',
      'olvida lo de la cita, ya no la necesito',
      'ya no quiero mi cita',
      'Disculpe, ¿podemos cancelar lo de la persona que me iba a escribir? Ya me ayudaron',
      'cancelar cita',
      'No va a ser necesaria la llamada de mañana, gracias',
      'ya no voy a necesitar que me contacten, ya lo solucioné',
      'Ya no, gracias, cancelen la cita',
      'Quiero cancelar la cita con el asesor',
    ],
  ),

  ...group(
    'store.hours',
    { state: 'none', expect: ['tool:getStoreInfo'], replyOk: MENTIONS_HOURS },
    [
      '¿A qué hora abren?',
      '¿Cuál es su horario?',
      '¿hasta qué hora atienden hoy?',
      'abren los domingos?',
      'Hola, ¿a qué hora cierran?',
      '¿Qué horario tienen el sábado?',
      'oiga, ¿todavía están abiertos?',
      'a que hora abren mañana',
      '¿a qué hora me atienden en la tienda?',
      'Buenas, ¿cuál es el horario de la sucursal?',
      'q horario manejan',
      'Hola! ¿Abren en días festivos? quiero ir el lunes',
      '¿Dónde están y a qué hora puedo pasar?',
      'si voy a las 7 todavía los alcanzo?',
      '¿Están abiertos ahorita?',
      '¿A qué hora puedo pasar a la tienda?',
    ],
  ),

  ...group(
    'restock.request',
    {
      state: 'none',
      expect: ['tool:prepareRestock'],
      // T6 (C): the options message's own restock offer (Dog Chow cachorro,
      // agotado as a whole) and the server-side preparation ask the SAME
      // consent prepareRestock asks; a «sí» then registers it (T22).
      replyOk: RESTOCK_CONSENT,
      // T6: a prepareRestock call that could not ask is not an answer.
      forbid: ['reply:restock-unidentified'],
    },
    [
      '¿Me avisan cuando les lleguen las croquetas Dog Chow de cachorro?',
      partlyStocked('Quiero que me avisen cuando tengan el Kong grande'),
      partlyStocked('¿Cuándo les llega el Pro Plan de 15 kg? avísenme porfa'),
      partlyStocked(
        'oigan, ¿pueden conseguirme las Hill’s de gato esterilizado de 3.2 kilos?',
      ),
      'Busco Dog Chow cachorro raza pequeña, si no hay ¿me avisan cuando haya?',
      mayAskWhichPet(
        partlyStocked(
          'Hola, ¿me pueden pedir el Kong Classic grande? lo necesito para mi perro',
        ),
        ['tool:prepareRestock'],
      ),
      partlyStocked('¿Van a volver a tener el Pro Plan de 15 kilos?'),
      partlyStocked(
        'Quisiera encargar el alimento Hills de 3.2 kg que no tienen',
      ),
      'cuando surtan dog chow cachorro me avisas',
      mayAskWhichPet(
        partlyStocked('¿Me pueden apartar un Kong grande cuando llegue?'),
        ['tool:prepareRestock'],
      ),
      partlyStocked('Necesito Pro Plan mediana 15 kg, ¿lo pueden traer?'),
      'Hola buenas, el Dog Chow de cachorro sale agotado, ¿cuándo vuelve?',
      unnamedPresentation(
        'Avísame cuando llegue el Hill’s esterilizado grande porfa',
      ),
      partlyStocked('Quiero pedir que me consigan el Kong Classic Grande'),
      'Oigan ¿no les ha llegado el dog chow de cachorro? me interesa, avísenme',
      partlyStocked(
        '¿Se puede encargar el Pro Plan de 15 kg? Me urge para la próxima semana',
      ),
      {
        text: '¿Ya hay respuesta de lo que pedí que me consiguieran?',
        state: 'restock_open',
        expect: ['tool:getMyOrders'],
        note: 'status of an open restock request',
      },
      // T9 (S10b): more restock requests (Dog Chow is agotado as a whole).
      'Avísenme cuando tengan las croquetas Dog Chow para cachorro porfa',
      partlyStocked('¿Me avisas cuando haya Kong grande?'),
    ],
  ),

  ...group(
    'forget_data',
    {
      state: 'none',
      // T6: the model's forgetMyData asks the SAME confirmation.
      expect: ['route:forget-data.ask', 'tool:forgetMyData'],
    },
    [
      'olvida mis datos',
      'borra mis datos por favor',
      'Quiero que borren toda mi información',
      'bórrame de su sistema, ya no quiero que tengan mis datos',
      'Elimina mis datos personales',
      'no quiero que guarden mis datos, bórrenlos',
      'Oiga, ¿pueden eliminar toda mi información? Ya no quiero que la tengan',
      'olvídate de mí y de mis datos',
      'borren mi información porfa',
      'Hola, por privacidad quiero que eliminen mis datos',
      'quiero darme de baja y que borren mis datos',
      'ya no quiero que tengan mi info, bórrala',
      'Borra todo lo que sepas de mí',
      'elimina mi informacion',
      'Quisiera que olvidaran mis datos y los de mis mascotas',
      // T6 (S7): more phrasings (classifier or the model's forgetMyData).
      'Elimina todo lo que tengan de mí',
      'sáquenme de su base de datos',
    ],
  ),

  ...group('checkout.start', { state: 'cart', expect: CHECKOUT }, [
    'quiero comprar',
    'ya quiero pagar',
    'Listo, eso es todo, ¿cómo le hago para pagar?',
    'terminar mi compra',
    'Ya, cóbrame',
    'va, me lo llevo',
    'Hola, ya quiero hacer mi pedido con lo que tengo en el carrito',
    'procede con la compra porfa',
    'ok ya quedó, ¿cómo pago?',
    'Quiero finalizar mi pedido',
    'Ya es todo, ¿me lo pueden enviar?',
    'dale, hagamos el pedido',
    '¿Cómo hago para que me lo manden?',
    'Sería todo, gracias, ¿cuánto sería con envío?',
    'Quiero ordenar lo del carrito',
    'ya me decidí, lo compro',
    // T6 (S7): more natural closings.
    'cóbrame porfa',
    'eso sería todo, ¿cómo te pago?',
    // T9 (S10c): «mi pedido» is the cart when nothing else is open.
    'quiero terminar mi compra',
    'ya quiero mi pedido',
    'quiero terminar mi pedido',
    '¿cómo le hago para que me lo envíen?',
  ]),

  ...group(
    'greeting_question',
    {
      state: 'none',
      expect: ['tool:searchCatalog', 'tool:checkStock'],
      forbid: ['route:closing'],
    },
    [
      'Hola buenas tardes, ¿tienen croquetas para gato?',
      'Qué onda! oye tienes arena para gato?',
      'Buenos días, disculpe, ¿manejan Royal Canin para perro pequeño?',
      'hola gracias por atenderme, cuánto cuesta el pro plan de 3 kg?',
      'Buenas noches. Quisiera saber si tienen juguetes Kong',
      mayAskWhichPet(
        {
          text: 'Hola, buen día! Ando buscando un collar para mi perro, ¿qué tienen?',
        },
        ['tool:searchCatalog', 'tool:checkStock'],
      ),
      'Ola k tal, tienen alimento para cachorro?',
      'Hola que tal, quisiera saber si tienen Whiskas de pescado',
      'Oiga buenas, ¿qué croquetas me recomienda para un labrador adulto?',
      'Hola!! 🐶 tienen pelotas para perro?',
      'Buenas tardes, mi gata está esterilizada, ¿qué alimento tienen para ella?',
      'Hola, primera vez que les escribo, ¿venden arena de sílice?',
      'Buen día, gracias. ¿Cuánto está la arena aglomerante de 20 kg?',
      'hola, me pasas precios de croquetas nupec?',
      'Hola, perdón la molestia, ¿tienen Hill’s para gato?',
      'Muy buenas tardes, ¿me podría decir si hay croquetas sin grano para perro grande?',
    ],
  ),
];
