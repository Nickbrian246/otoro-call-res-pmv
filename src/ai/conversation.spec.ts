import type OpenAI from 'openai';
import { MenuItem } from '../menu/menu.entities';
import { OrderDraft } from '../orders/order-draft';
import {
  chefChoiceProblem,
  isNegative,
  isQuestion,
  CallContext,
  missingDoneness,
  CallLanguage,
  Conversation,
  reasoningParams,
  keepConfirmedName,
  parseToolArgs,
} from './conversation';

type Turn = { say?: string; tools?: [name: string, args: object][] };

/** OpenAI falso: cada llamada a create() devuelve el siguiente turno del guion, en streaming. */
function scriptedOpenAI(script: Turn[]) {
  const create = jest.fn(() => {
    const turn = script.shift();
    if (!turn) throw new Error('guion agotado');
    const chunks = [
      ...(turn.say ? [{ content: turn.say }] : []),
      ...(turn.tools ?? []).map(([name, args], index) => ({
        tool_calls: [
          {
            index,
            id: `call_${name}_${index}`,
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      })),
    ];
    return Promise.resolve(
      (async function* () {
        for (const delta of chunks) {
          await Promise.resolve();
          yield { choices: [{ delta }] };
        }
      })(),
    );
  });
  return {
    client: { chat: { completions: { create } } } as unknown as OpenAI,
    create,
  };
}

const menu = [
  { id: 1, displayName: 'California Roll', price: 6 },
  { id: 2, displayName: 'Noodles', price: 2.5 },
] as MenuItem[];

function setup(
  script: Turn[],
  transferAvailable = false,
  caller: CallContext['caller'] = null,
  hours: CallContext['hours'] = null,
) {
  const { client, create } = scriptedOpenAI(script);
  const submit = jest.fn();
  const conversation = new Conversation(
    client,
    'test-model',
    'system',
    new OrderDraft(menu),
    { submit },
    {
      callId: 'CA1',
      locationId: 1,
      customerPhone: '+10000000000',
      transferAvailable,
      caller,
      hours,
    },
    'Otoro Hibachi Leeds, what can I get you?',
  );
  const languages: CallLanguage[] = [];
  const say = async (userText: string) => {
    let heard = '';
    const result = await conversation.reply(
      userText,
      {
        onToken: (token) => (heard += token),
        onLanguage: (language) => languages.push(language),
      },
      new AbortController().signal,
    );
    return { ...result, heard };
  };
  /** Resultados de tools que el modelo recibió en su última petición. */
  const toolResults = () => {
    const [{ messages }] = create.mock.calls.at(-1) as unknown as [
      { messages: { role: string; content: string }[] },
    ];
    return messages
      .filter((message) => message.role === 'tool')
      .map(
        (message) =>
          JSON.parse(message.content) as { ok: boolean; error?: string },
      );
  };
  return { say, submit, languages, toolResults, conversation, create };
}

describe('Conversation', () => {
  it('flujo completo: pedir, releer, confirmar con nombre y colgar', async () => {
    const { say, submit } = setup([
      { tools: [['set_order_item', { item_id: 1, quantity: 2, notes: '' }]] },
      { say: 'Two California Rolls. Anything else?' },
      { say: 'Can I get a name for the order?' },
      { tools: [['get_order', {}]] },
      { say: 'Two California Rolls, twelve dollars. Is that right?' },
      { tools: [['confirm_order', { customer_name: 'Nick' }]] },
    ]);

    expect((await say('two california rolls')).endCall).toBe(false);
    await say("that's it");
    await say('Nick');
    expect(submit).not.toHaveBeenCalled();

    const last = await say('yes');
    // La despedida la dice el servidor justo después de confirmar, sin otra vuelta al modelo.
    expect(last).toMatchObject({
      heard:
        'Thank you, Nick! It will be ready in about 10 to 15 minutes. Have a great day!',
      endCall: true,
    });
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        customerName: 'Nick',
        customerPhone: '+10000000000',
        total: 12,
      }),
    );
  });

  it('si el cliente no alcanzó a oír la lectura del pedido, no se puede confirmar: hay que leerla otra vez', async () => {
    const { say, submit, toolResults, conversation } = setup([
      { tools: [['set_order_item', { item_id: 1, quantity: 1, notes: '' }]] },
      { say: 'Perfect, anything else?' },
      { tools: [['get_order', {}]] },
      {
        say: "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
      },
      { tools: [['confirm_order', { customer_name: 'Nick' }]] },
      { say: "Okay, let's confirm your order again." },
    ]);
    await say('a california roll');
    await say("that's all");
    // Habló encima y no oyó nada de la lectura.
    conversation.noteInterruption('');
    await say('yes, Nick');
    expect(submit).not.toHaveBeenCalled();
    expect(toolResults().at(-1)).toMatchObject({ ok: false });
  });

  it('no confirma sin nombre ni sin haber releído la orden después del último cambio', async () => {
    const { say, submit, toolResults } = setup([
      { tools: [['set_order_item', { item_id: 1, quantity: 1, notes: '' }]] },
      { tools: [['confirm_order', { customer_name: '  ' }]] },
      { tools: [['confirm_order', { customer_name: 'Nick' }]] },
      { tools: [['get_order', {}]] },
      { tools: [['set_order_item', { item_id: 2, quantity: 1, notes: '' }]] },
      { tools: [['confirm_order', { customer_name: 'Nick' }]] },
      { say: 'Let me read that back.' },
    ]);

    await say('one california roll, confirm it');

    expect(submit).not.toHaveBeenCalled();
    const errors = toolResults().map((result) => result.error ?? 'ok');
    expect(errors).toEqual([
      'ok',
      expect.stringMatching(/Missing customer name/),
      expect.stringMatching(/read back/),
      'ok',
      'ok',
      expect.stringMatching(/read back/),
    ]);
  });

  it('cambia de idioma y se despide en ese idioma si el modelo cuelga sin hablar', async () => {
    const { say, languages } = setup([
      { tools: [['switch_language', { language: 'es' }]] },
      { say: 'Claro, ¿qué le gustaría ordenar?' },
      { tools: [['end_call', {}]] },
    ]);

    await say('español por favor');
    expect(languages).toEqual(['es']);

    const last = await say('nada, gracias');
    expect(last.endCall).toBe(true);
    expect(last.heard).toMatch(/Muchas gracias/);
  });

  it('transfer_to_manager con argumentos cortados igual transfiere, sin otra vuelta (Leeds, 21 dic.)', async () => {
    const { client: base, create } = scriptedOpenAI([]);
    void base;
    const chunks = [
      { content: "One moment, I'll connect you with a manager." },
      {
        tool_calls: [
          {
            index: 0,
            id: 'call_a',
            function: {
              name: 'transfer_to_manager',
              arguments: '{"reason":"Caller',
            },
          },
        ],
      },
    ];
    create.mockImplementation(() =>
      Promise.resolve(
        (async function* () {
          for (const delta of chunks) {
            await Promise.resolve();
            yield { choices: [{ delta }] };
          }
        })(),
      ),
    );
    const conversation = new Conversation(
      { chat: { completions: { create } } } as unknown as OpenAI,
      'test-model',
      'system',
      new OrderDraft(menu),
      { submit: jest.fn() },
      {
        callId: 'CA1',
        locationId: 1,
        customerPhone: '+10000000000',
        transferAvailable: true,
        caller: null,
        hours: null,
      },
      'Otoro Hibachi Leeds, what can I get you?',
    );
    const result = await conversation.reply(
      'transfer me',
      { onToken: () => undefined, onLanguage: () => undefined },
      new AbortController().signal,
    );
    expect(result).toMatchObject({ transfer: true, endCall: false });
    expect(create).toHaveBeenCalledTimes(1); // no hubo otra vuelta por un error
  });

  it('parseToolArgs: transfer nunca falla por argumentos cortados; las demás sí avisan', () => {
    expect(
      parseToolArgs('transfer_to_manager', '{"reason":"caller as'),
    ).toEqual({});
    expect(() => parseToolArgs('set_order_item', '{"item_id":')).toThrow();
    expect(parseToolArgs('end_call', '')).toEqual({});
  });

  it('transfiere a un gerente solo si hay uno disponible', async () => {
    const without = setup([
      { tools: [['transfer_to_manager', { reason: 'asked for manager' }]] },
      { say: 'Sorry, no manager is available right now.' },
    ]);
    const first = await without.say('manager now');
    expect(first).toMatchObject({ transfer: false, endCall: false });
    expect(without.toolResults()[0].error).toMatch(/No manager/);

    const withManager = setup(
      [{ tools: [['transfer_to_manager', { reason: 'upset caller' }]] }],
      true,
    );
    const second = await withManager.say('this is ridiculous, get me a person');
    expect(second).toMatchObject({ transfer: true, endCall: false });
    expect(second.heard).toMatch(/manager/);
  });

  it('a un número bloqueado no le toma pedidos', async () => {
    const { say, submit, toolResults } = setup(
      [
        { tools: [['set_order_item', { item_id: 1, quantity: 1, notes: '' }]] },
        { say: 'Sorry, please order in person.' },
      ],
      false,
      { name: 'Nick', list: 'blacklist', usual: null },
    );
    await say('one california roll');
    expect(toolResults()[0].error).toMatch(/not available for this number/);
    expect(submit).not.toHaveBeenCalled();
  });
});

describe('reasoningParams', () => {
  it('manda reasoning_effort "none" a los modelos que razonan y nada a gpt-4.x', () => {
    expect(reasoningParams('gpt-6-luna')).toEqual({ reasoning_effort: 'none' });
    expect(reasoningParams('gpt-5.6-luna')).toEqual({
      reasoning_effort: 'none',
    });
    expect(reasoningParams('gpt-4.1-mini')).toEqual({});
  });

  it('no cuelga con un pedido abierto (broma o grosería) salvo que el cliente lo cancele', async () => {
    const { say, toolResults } = setup([
      { tools: [['set_order_item', { item_id: 1, quantity: 1, notes: '' }]] },
      { say: 'Certainly.' },
      { say: 'Haha, bye!', tools: [['end_call', { cancel_order: false }]] },
      { say: ' Sorry about that. What else can I get you?' },
      {
        say: 'Okay, your order is canceled.',
        tools: [['end_call', { cancel_order: true }]],
      },
    ]);
    await say('one california roll');
    const joke = await say('some rude joke');
    expect(joke.endCall).toBe(false);
    expect(toolResults().at(-1)?.error).toMatch(/Do not hang up/);

    const cancel = await say('cancel my whole order');
    expect(cancel.endCall).toBe(true);
  });
});

describe('Conversation: fuera de horario', () => {
  it('si ya no se aceptan pedidos, puede colgar aunque el pedido quede abierto', async () => {
    const closedAllWeek = {
      days: Array.from({ length: 7 }, () => null),
      lastOrderMinutes: 10,
      lastPickupMinutes: 10,
    };
    const { say, submit, toolResults } = setup(
      [
        { tools: [['set_order_item', { item_id: 1, quantity: 2, notes: '' }]] },
        { say: 'Two California Rolls. Anything else?' },
        { say: 'Can I get a name for the order?' },
        { tools: [['get_order', {}]] },
        { say: 'Two California Rolls, twelve dollars. Is that right?' },
        { tools: [['confirm_order', { customer_name: 'Nick' }]] },
        {
          say: "Sorry, we're no longer taking orders today. Have a good night.",
          tools: [['end_call', { cancel_order: false }]],
        },
      ],
      false,
      null,
      closedAllWeek,
    );
    await say('two california rolls');
    await say("that's it");
    await say('Nick');
    const last = await say('yes');
    expect(submit).not.toHaveBeenCalled();
    expect(toolResults().at(-1)?.error).toMatch(/call end_call/);
    expect(last.endCall).toBe(true);
  });
});

describe('Conversation: cierre a media llamada', () => {
  it('si ya pasó la hora del último pedido, end_call no se bloquea', async () => {
    const closedAllWeek = {
      days: Array.from({ length: 7 }, () => null),
      lastOrderMinutes: 10,
      lastPickupMinutes: 10,
    };
    const { say } = setup(
      [
        { tools: [['set_order_item', { item_id: 1, quantity: 1, notes: '' }]] },
        { say: 'Certainly.' },
        {
          say: "Sorry, we're no longer taking orders today. Good night.",
          tools: [['end_call', { cancel_order: false }]],
        },
      ],
      false,
      null,
      closedAllWeek,
    );
    await say('one california roll');
    expect((await say('ok')).endCall).toBe(true);
  });
});

describe('Conversation: confirmar y turnos', () => {
  it('no confirma en el mismo turno en que leyó la orden', async () => {
    const { say, submit, toolResults } = setup([
      {
        tools: [
          [
            'set_order_item',
            { line_number: 0, item_id: 1, quantity: 1, notes: '' },
          ],
        ],
      },
      { say: 'Certainly.' },
      { tools: [['set_customer_name', { customer_name: 'Nick' }]] },
      { tools: [['get_order', {}]] },
      { tools: [['confirm_order', { customer_name: '' }]] },
      {
        say: 'One California Roll, six dollars before tax. Does that sound right?',
      },
      { tools: [['confirm_order', { customer_name: '' }]] },
      { say: 'Thank you, Nick!' },
    ]);
    await say('one california roll');
    await say("that's it, it's Nick");
    expect(toolResults().at(-1)?.error).toMatch(/not answered yet/);
    expect(submit).not.toHaveBeenCalled();
    await say('yes');
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ customerName: 'Nick' }),
    );
  });

  it('los avisos de pausa y silencio no cuentan como un sí', async () => {
    const { say, submit, toolResults } = setup([
      {
        tools: [
          [
            'set_order_item',
            { line_number: 0, item_id: 1, quantity: 1, notes: '' },
          ],
        ],
      },
      { say: 'Certainly.' },
      { tools: [['get_order', {}]] },
      { say: 'Does that sound right?' },
      { tools: [['confirm_order', { customer_name: 'Nick' }]] },
      { say: 'Does that sound right?' },
    ]);
    await say('one california roll');
    await say("that's it");
    await say('[silence]');
    expect(toolResults().at(-1)?.error).toMatch(/not answered yet/);
    expect(submit).not.toHaveBeenCalled();
  });
});

describe('Conversation: lectura en voz real (sin get_order)', () => {
  it('si leyó el pedido sin get_order y el cliente dijo que sí, confirma sin volver a preguntar', async () => {
    const { conversation, submit } = setup([]);
    const run = (name: string, args: object) =>
      conversation.executeTool(name, JSON.stringify(args));
    conversation.noteCallerTurn('one california roll');
    await run('set_order_item', {
      line_number: 0,
      item_id: 1,
      quantity: 1,
      notes: '',
    });
    conversation.noteCallerTurn("that's it");
    conversation.noteReadBack(
      "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
    );
    conversation.noteCallerTurn('yes');
    conversation.noteCallerTurn('Nick');
    await run('set_customer_name', { customer_name: 'Nick' });
    const { result } = await run('confirm_order', { customer_name: 'Nick' });
    expect(result).toMatchObject({ ok: true });
    expect(submit).toHaveBeenCalled();
  });

  it('una pregunta que no es la lectura del pedido no cuenta', async () => {
    const { conversation, submit } = setup([]);
    conversation.noteCallerTurn('a crunch roll');
    await conversation.executeTool(
      'set_order_item',
      JSON.stringify({ line_number: 0, item_id: 1, quantity: 1, notes: '' }),
    );
    conversation.noteReadBack('The Super Crunch Roll? Does that sound right?');
    conversation.noteCallerTurn('yes');
    const { result } = await conversation.executeTool(
      'confirm_order',
      JSON.stringify({ customer_name: 'Nick' }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(submit).not.toHaveBeenCalled();
  });
});

describe('Conversation: velocidad', () => {
  it('si ya dijo su respuesta al anotar, no hace otra vuelta al modelo', async () => {
    const { say } = setup([
      {
        say: 'Certainly.',
        tools: [
          [
            'set_order_item',
            { line_number: 0, item_id: 1, quantity: 1, notes: '' },
          ],
        ],
      },
      { say: 'Anything else?' },
    ]);
    const first = await say('one california roll');
    expect(first.heard).toBe('Certainly.');
    const second = await say('[pause]');
    expect(second.heard).toBe('Anything else?');
  });
});

describe('missingDoneness', () => {
  it('pide el término solo en platillos con steak o filet que no lo traen', () => {
    expect(
      missingDoneness([
        { name: 'Steak Dinner', notes: 'fried rice' },
        { name: 'Filet Mignon Combo', notes: 'fried rice, medium rare' },
        { name: 'Chicken Dinner', notes: '' },
        { name: 'Steak Bowl', notes: 'well done' },
        { name: 'Steak Bento', notes: 'medium spicy' },
        { name: 'Filet Mignon Dinner', notes: "chef's choice" },
      ]),
    ).toEqual(['Steak Dinner', 'Steak Bento']);
  });
});

describe('missingDoneness: "well" solo (pedido 23 de Homewood, 18 dic)', () => {
  it('"well" o "cooked well" cuentan como término; "as well" y "well with…" no', () => {
    expect(
      missingDoneness([
        { name: 'Steak Chicken Shrimp Combo', notes: 'no broccoli, well' },
        { name: 'Steak Bowl', notes: 'steak cooked well' },
        { name: 'Steak Dinner', notes: 'extra rice as well' },
        { name: 'Steak Bento', notes: 'well with extra sauce' },
        { name: 'Filet Mignon Dinner', notes: 'medium well' },
      ]),
    ).toEqual(['Steak Dinner', 'Steak Bento']);
  });
});

describe('Conversation: lista para cerrar (una sola lectura por versión del pedido)', () => {
  it('si el cliente pidió la lectura y dijo que sí, se confirma sin volver a leer', async () => {
    const { say, submit, conversation } = setup([
      {
        tools: [
          [
            'set_order_item',
            { line_number: 0, item_id: 1, quantity: 1, notes: '' },
          ],
        ],
      },
      { say: 'Perfect, anything else?' },
      { tools: [['get_order', {}]] },
      {
        say: "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
      },
      { say: 'Can I get a name for the order?' },
      { tools: [['set_customer_name', { customer_name: 'Nick' }]] },
      { tools: [['confirm_order', { customer_name: 'Nick' }]] },
      { say: 'Thank you, Nick!' },
    ]);
    await say('one california roll');
    await say('can you confirm my order?');
    await say('yes');
    expect(conversation.callState).toMatch(
      /\[x\] Caller said yes to the read-back/,
    );
    expect(conversation.callState).toMatch(
      /Do not read the order again\. Ask for a name/,
    );
    await say('Nick');
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ customerName: 'Nick' }),
    );
  });

  it('volver a guardar un platillo sin cambios no pide otra lectura; un cambio real sí', async () => {
    const { say, conversation } = setup([
      {
        tools: [
          [
            'set_order_item',
            { line_number: 0, item_id: 1, quantity: 1, notes: '' },
          ],
        ],
      },
      { say: 'Perfect, anything else?' },
      { tools: [['get_order', {}]] },
      {
        say: "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
      },
      {
        tools: [
          [
            'set_order_item',
            { line_number: 1, item_id: 1, quantity: 1, notes: '' },
          ],
        ],
      },
      { say: 'Can I get a name?' },
      {
        tools: [
          [
            'set_order_item',
            { line_number: 0, item_id: 2, quantity: 1, notes: '' },
          ],
        ],
      },
      { say: 'Perfect, anything else?' },
    ]);
    await say('one california roll');
    await say("that's it");
    await say('yes');
    expect(conversation.callState).toMatch(/\[x\] Order read back/);
    await say('add noodles');
    expect(conversation.callState).toMatch(/\[ \] Order read back/);
  });
});

describe('Conversation: el sí cuenta solo como respuesta a la lectura', () => {
  const add = (c: Conversation) =>
    c.executeTool(
      'set_order_item',
      JSON.stringify({ line_number: 0, item_id: 1, quantity: 1, notes: '' }),
    );

  it('una pregunta no cuenta como sí; cualquier respuesta afirmativa después sí (la IA juzga)', async () => {
    const { conversation } = setup([]);
    conversation.noteCallerTurn('one california roll');
    await add(conversation);
    conversation.noteReadBack(
      "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
    );
    conversation.noteCallerTurn('is it spicy?');
    expect(conversation.callState).toMatch(
      /\[ \] Caller said yes to the read-back/,
    );
    conversation.noteCallerTurn("okay, that's all");
    expect(conversation.callState).toMatch(
      /\[x\] Caller said yes to the read-back/,
    );
  });

  it('un "no, wait" no cuenta; tras el no hay que volver a preguntar; un "Jes." sí, y luego no se deshace', async () => {
    const { conversation } = setup([]);
    conversation.noteCallerTurn('one california roll');
    await add(conversation);
    conversation.noteReadBack(
      "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
    );
    conversation.noteCallerTurn('no, wait');
    expect(conversation.callState).toMatch(/\[ \] Caller said yes/);
    // Después de un "no", lo siguiente no confirma (p. ej. "okay" al pedirle el nombre)…
    conversation.noteCallerTurn('Okay.');
    expect(conversation.callState).toMatch(/\[ \] Caller said yes/);
    // …hasta que la IA vuelve a preguntar.
    conversation.noteReadBack('Does that sound right?');
    conversation.noteCallerTurn('Jes.');
    expect(conversation.callState).toMatch(/\[x\] Caller said yes/);
    // Ya dijo que sí: contestar el nombre con "No, it's Mike" no lo deshace.
    conversation.noteCallerTurn("No, it's Mike");
    expect(conversation.callState).toMatch(/\[x\] Caller said yes/);
  });

  it('decir el total cuando el cliente lo pregunta no cuenta como lectura', async () => {
    const { conversation } = setup([]);
    conversation.noteCallerTurn('one california roll');
    await add(conversation);
    conversation.noteCallerTurn("what's my total?");
    conversation.noteReadBack('Your total is six dollars before tax.');
    conversation.noteCallerTurn('okay');
    expect(conversation.callState).toMatch(/\[ \] Order read back/);
  });
});

describe('Conversation: lectura con el total equivocado', () => {
  const wrong =
    "Okay, let's confirm your order: one California Roll. Your total is nine dollars before tax. Does that sound right?";
  const right =
    "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?";
  const addRoll = (conversation: Conversation) =>
    conversation.executeTool(
      'set_order_item',
      JSON.stringify({ line_number: 0, item_id: 1, quantity: 1, notes: '' }),
    );

  it('un total distinto al del pedido no cuenta como lectura y se le dice el correcto', async () => {
    const { conversation } = setup([]);
    conversation.noteCallerTurn('one california roll');
    await addRoll(conversation);
    expect(conversation.noteReadBack(wrong)).toBe(false);
    conversation.noteCallerTurn('yes');
    expect(conversation.callState).toMatch(/\[ \] Order read back/);
    expect(conversation.callState).toMatch(
      /said the total is \$9\.00, but the order total is \$6\.00/,
    );
    // La segunda vez bien: cuenta y ya no sale el aviso.
    expect(conversation.noteReadBack(right)).toBe(true);
    conversation.noteCallerTurn('yes');
    expect(conversation.callState).toMatch(/\[x\] Caller said yes/);
    expect(conversation.callState).not.toMatch(/order total is \$6\.00\./);
  });

  it.each([
    [true, /call transfer_to_manager now/],
    [false, /Read exactly this, word for word.*1 California Roll.*\$6\.00/],
  ])(
    'dos lecturas equivocadas: con gerente=%s',
    async (transferAvailable, expected) => {
      const { conversation } = setup([], transferAvailable);
      conversation.noteCallerTurn('one california roll');
      await addRoll(conversation);
      conversation.noteReadBack(wrong);
      conversation.noteCallerTurn('yes');
      conversation.noteReadBack(wrong);
      expect(conversation.callState).toMatch(expected);
    },
  );

  it('get_order dos veces en la misma respuesta: a la segunda se le dice que conteste', async () => {
    const { say, toolResults } = setup([
      { tools: [['get_order', {}]] },
      { tools: [['get_order', {}]] },
      { say: 'Anything else?' },
    ]);
    await say('what do I have?');
    const results = toolResults() as { note?: string }[];
    expect(results.at(-1)?.note).toMatch(/Do not call get_order again/);
  });
});

describe('Conversation: español y lecturas que no se dijeron en voz', () => {
  it('"Sí." con acento cuenta como sí tras la lectura en español', async () => {
    const { conversation } = setup([]);
    conversation.noteCallerTurn('un california roll');
    await conversation.executeTool(
      'set_order_item',
      JSON.stringify({ line_number: 0, item_id: 1, quantity: 1, notes: '' }),
    );
    conversation.noteReadBack(
      'Muy bien, vamos a confirmar su pedido: un California Roll. Su total es seis dólares antes de impuestos. ¿Está todo correcto?',
    );
    conversation.noteCallerTurn('Sí.');
    expect(conversation.callState).toMatch(
      /\[x\] Caller said yes to the read-back/,
    );
  });

  it('get_order sin leer el pedido en voz no marca la lectura', async () => {
    const { conversation } = setup([]);
    conversation.noteCallerTurn('one california roll');
    await conversation.executeTool(
      'set_order_item',
      JSON.stringify({ line_number: 0, item_id: 1, quantity: 1, notes: '' }),
    );
    await conversation.executeTool('get_order', '{}');
    conversation.noteReadBack('Does that sound right?');
    conversation.noteCallerTurn('yes');
    expect(conversation.callState).toMatch(/\[ \] Order read back/);
    expect(conversation.callState).toMatch(/\[ \] Caller said yes/);
  });
});

describe('Conversation: turno tardío anterior a la lectura', () => {
  it('no cuenta como sí ni como "ya contestó"', async () => {
    const { conversation } = setup([]);
    conversation.noteCallerTurn('one california roll');
    await conversation.executeTool(
      'set_order_item',
      JSON.stringify({ line_number: 0, item_id: 1, quantity: 1, notes: '' }),
    );
    conversation.noteReadBack(
      "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
    );
    conversation.noteCallerTurn("that's all, thanks", true);
    expect(conversation.callState).toMatch(/\[ \] Caller said yes/);
    conversation.noteCallerTurn('yes');
    expect(conversation.callState).toMatch(/\[x\] Caller said yes/);
  });
});

describe('isNegative / isQuestion', () => {
  it('frases con "no" que son un sí', () => {
    for (const t of [
      "No, that's all",
      "Nope, that's everything",
      'No, thank you',
      'Yes, no changes',
      'Yes, nothing to add',
      "yeah no that's perfect",
      'No, eso es todo',
      'No, está bien',
      'Sí, no hay cambios',
      "No problem, that's all",
    ]) {
      expect([t, isNegative(t)]).toEqual([t, false]);
    }
  });
  it('un no claro o un cambio', () => {
    for (const t of [
      "That's not correct",
      'Nah.',
      'Not quite',
      'I said two',
      'It should be medium',
      'No, wait',
      'Espera, quita la cebolla',
    ]) {
      expect([t, isNegative(t)]).toEqual([t, true]);
    }
  });
  it('preguntas aunque no traigan "?"', () => {
    expect(isQuestion('how long will it take')).toBe(true);
    expect(isQuestion('is that with tax')).toBe(true);
    expect(isQuestion("yes that's it")).toBe(false);
  });
});

describe('Conversation: una nueva lectura pide una respuesta nueva', () => {
  it('si se vuelve a leer el pedido, un "No." después ya no confirma con el sí de antes', async () => {
    const { conversation } = setup([]);
    conversation.noteCallerTurn('one california roll');
    await conversation.executeTool(
      'set_order_item',
      JSON.stringify({ line_number: 0, item_id: 1, quantity: 1, notes: '' }),
    );
    const readBack =
      "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?";
    conversation.noteReadBack(readBack);
    conversation.noteCallerTurn('Yes.');
    expect(conversation.callState).toMatch(/\[x\] Caller said yes/);
    conversation.noteReadBack(readBack);
    conversation.noteCallerTurn('No.');
    expect(conversation.callState).toMatch(/\[ \] Caller said yes/);
  });
});

describe('isNegative / isQuestion: más casos de la revisión', () => {
  it('"Nope, all good", "That\'s all, no more" y "Yes, nothing missing" son un sí', () => {
    for (const t of [
      'Nope, all good',
      "That's all, no more",
      'Yes, nothing missing',
    ]) {
      expect([t, isNegative(t)]).toEqual([t, false]);
    }
  });
  it('una duda no es un sí', () => {
    expect(isQuestion('Hmm, let me ask my wife')).toBe(true);
    expect(isQuestion('Hmm.')).toBe(true);
    expect(isQuestion("I'm not sure")).toBe(true);
  });
});

describe('isQuestion: español', () => {
  it('"Sí, no se preocupe" es un sí; "No lo sé" es duda', () => {
    expect(isQuestion('Sí, no se preocupe')).toBe(false);
    expect(isQuestion('Bueno, se ve bien')).toBe(false);
    expect(isQuestion('No lo sé.')).toBe(true);
    expect(isNegative('No more onions')).toBe(true);
  });
});

describe('isNegative / isQuestion: tercera ronda', () => {
  it('sí en español con "no" no es un no', () => {
    for (const t of [
      'Sí, no se preocupe',
      'Sí, no hay problema',
      'No, está perfecto',
      'No, todo bien',
      'No, nada más',
      'Nope, nothing more',
    ]) {
      expect([t, isNegative(t)]).toEqual([t, false]);
    }
  });
  it('"let me see" es duda salvo que diga que sí', () => {
    expect(isQuestion('Yeah, let me see')).toBe(true);
    expect(isQuestion("Let me see... yes, that's right")).toBe(false);
  });
});

import { kitchenNotesProblem } from './conversation';
describe('kitchenNotesProblem', () => {
  it('deja pasar notas de cocina', () => {
    for (const n of [
      '',
      'medium rare',
      'no rice, extra noodles',
      'ALLERGY: avocado, no avocado',
      '1 extra yum yum sauce (extra charge)',
      'customer asks: items separate',
    ]) {
      expect(kitchenNotesProblem(n)).toBeNull();
    }
  });
  it('rechaza preguntas y frases copiadas', () => {
    for (const n of [
      'How would you like the steak in the bowl and the filet? Medium.',
      'swap rice for noodles, write extra noodles',
      'Swap rice for noodles. Extra noodles requested. (kitchen will see request)',
      'no salad; customer requests additional vegetables if possible. Kitchen may not be able to guarantee extra vegetables.',
    ]) {
      expect(kitchenNotesProblem(n)).not.toBeNull();
    }
  });
});

describe('Precios solo después de que el servidor los calcula', () => {
  it('un total dicho junto con un cambio no se dice: el modelo contesta otra vez con el total real', async () => {
    const { say } = setup([
      {
        say: 'Got it. That makes it six dollars, anything else?',
        tools: [['set_order_item', { item_id: 1, quantity: 2, notes: '' }]],
      },
      { say: 'Your total is twelve dollars before tax, anything else?' },
    ]);
    const { heard } = await say(
      'make it two california rolls, how much is it?',
    );
    expect(heard).toBe(
      'Got it. Your total is twelve dollars before tax, anything else?',
    );
    expect(heard).not.toContain('six dollars');
  });

  it('sin cambio al pedido el total sí se dice (lectura con get_order)', async () => {
    const { say } = setup([
      { tools: [['set_order_item', { item_id: 1, quantity: 1, notes: '' }]] },
      { say: 'Perfect, anything else?' },
      {
        say: "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
        tools: [['get_order', {}]],
      },
    ]);
    await say('a california roll');
    const { heard } = await say("that's all");
    expect(heard).toContain('Your total is six dollars before tax.');
  });

  it('"Perfect, anything else?" al anotar sale igual de rápido (sin otra vuelta)', async () => {
    const { say } = setup([
      {
        say: 'Perfect, anything else?',
        tools: [['set_order_item', { item_id: 1, quantity: 1, notes: '' }]],
      },
    ]);
    expect((await say('a california roll')).heard).toBe(
      'Perfect, anything else?',
    );
  });
});

describe('Después de mandar el pedido', () => {
  it('cualquier respuesta posterior termina la llamada y no se puede agregar nada', async () => {
    const { say, conversation } = setup([
      { tools: [['set_order_item', { item_id: 1, quantity: 1, notes: '' }]] },
      { say: 'Perfect, anything else?' },
      { tools: [['get_order', {}]] },
      {
        say: "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
      },
      { say: 'Is this under Nick?' },
      { tools: [['confirm_order', { customer_name: 'Nick' }]] },
      // El cliente quiere pedir otra cosa: la tool falla y la IA lo dice.
      { tools: [['set_order_item', { item_id: 2, quantity: 1, notes: '' }]] },
      {
        say: 'Your order is already in; please call again for a new one.',
      },
    ]);
    await say('a california roll');
    await say("that's all");
    await say('yes');
    expect((await say('yes, Nick')).endCall).toBe(true);
    expect(conversation.isConfirmed).toBe(true);
    const after = await say('can I order something else?');
    expect(after.endCall).toBe(true);
    expect(after.heard).toContain('call again');
  });
});

describe('chefChoiceProblem', () => {
  it('bloquea "chef\'s choice" si el cliente no lo dijo', () => {
    expect(
      chefChoiceProblem("chef's choice", ['two steak dinners please']),
    ).toBeTruthy();
    expect(chefChoiceProblem("steak chef's choice", ['yes'])).toBeTruthy();
  });
  it('lo permite si el cliente lo dejó a la cocina', () => {
    expect(
      chefChoiceProblem("chef's choice", ['whatever you think']),
    ).toBeNull();
    expect(
      chefChoiceProblem("chef's choice", ['como sea, tú escoge']),
    ).toBeNull();
    expect(chefChoiceProblem("chef's choice", ["chef's choice"])).toBeNull();
  });
  it('no toca otras notas', () => {
    expect(chefChoiceProblem('medium rare', [])).toBeNull();
  });
});

describe('Conversation: petición atorada', () => {
  it('si el modelo no manda nada a tiempo, repite la petición una vez y contesta', async () => {
    let calls = 0;
    const create = jest.fn((_body: unknown, opts: { signal: AbortSignal }) => {
      calls++;
      if (calls === 1)
        // Atorada: nunca manda nada; solo termina cuando la cancelan.
        return new Promise((_, reject) =>
          opts.signal.addEventListener('abort', () =>
            reject(new Error('aborted')),
          ),
        );
      return Promise.resolve(
        (async function* () {
          await Promise.resolve();
          yield { choices: [{ delta: { content: 'Sure, anything else?' } }] };
        })(),
      );
    });
    const conversation = new Conversation(
      { chat: { completions: { create } } } as unknown as OpenAI,
      'test-model',
      'system',
      new OrderDraft(menu),
      { submit: jest.fn() },
      {
        callId: 'CA1',
        locationId: 1,
        customerPhone: '+1',
        transferAvailable: false,
        caller: null,
        hours: null,
      },
      'hi',
    );
    conversation.firstChunkTimeoutMs = 20;
    let heard = '';
    const result = await conversation.reply(
      'chicken and shrimp',
      { onToken: (t) => (heard += t), onLanguage: () => undefined },
      new AbortController().signal,
    );
    expect(create).toHaveBeenCalledTimes(2);
    expect(heard).toBe('Sure, anything else?');
    expect(result.spoken).toBe('Sure, anything else?');
  });
});

describe('Conversation: el cliente hace una pausa y sigue hablando', () => {
  /** Mensajes de usuario y asistente que recibió el modelo en su última petición. */
  function lastMessages(create: jest.Mock) {
    const [{ messages }] = create.mock.calls.at(-1) as unknown as [
      { messages: { role: string; content: string | null }[] },
    ];
    // Sin el saludo inicial, que siempre va primero.
    return messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(1);
  }

  function build(create: jest.Mock) {
    return new Conversation(
      { chat: { completions: { create } } } as unknown as OpenAI,
      'test-model',
      'system',
      new OrderDraft(menu),
      { submit: jest.fn() },
      {
        callId: 'CA1',
        locationId: 1,
        customerPhone: '+10000000000',
        transferAvailable: false,
        caller: null,
        hours: null,
      },
      'Otoro Hibachi Leeds, what can I get you?',
    );
  }

  /** Respuesta en streaming que solo dice `text`. */
  const stream = (text: string) =>
    (async function* () {
      await Promise.resolve();
      yield { choices: [{ delta: { content: text } }] };
    })();

  /** Petición que se queda esperando hasta que la cancelen (el cliente siguió hablando). */
  const hangsUntilAborted = (_: unknown, { signal }: { signal: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')));
    });

  const handlers = { onToken: () => undefined, onLanguage: () => undefined };

  it('si la respuesta se cancela antes de decir algo, lo siguiente se junta en el mismo mensaje', async () => {
    const create = jest
      .fn()
      .mockImplementationOnce(hangsUntilAborted)
      .mockImplementationOnce(() =>
        Promise.resolve(stream('Perfect, anything else?')),
      );
    const conversation = build(create);

    const cut = new AbortController();
    const first = conversation.reply(
      'I want a hibachi chicken',
      handlers,
      cut.signal,
    );
    await Promise.resolve();
    cut.abort();
    await expect(first).rejects.toThrow();

    // Lo que hace la sesión antes de contestar: el cliente no oyó nada.
    conversation.noteInterruption('');
    await conversation.reply(
      'and shrimp',
      handlers,
      new AbortController().signal,
    );

    expect(lastMessages(create)).toEqual([
      { role: 'user', content: 'I want a hibachi chicken and shrimp' },
    ]);
  });

  it('si la IA ya había contestado pero el cliente no oyó nada, se quita esa respuesta y se junta', async () => {
    const create = jest
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve(stream('Perfect, anything else?')),
      )
      .mockImplementationOnce(() => Promise.resolve(stream('Got it.')));
    const conversation = build(create);

    await conversation.reply(
      'Can I get a California roll',
      handlers,
      new AbortController().signal,
    );
    conversation.noteInterruption('');
    await conversation.reply(
      'with no avocado',
      handlers,
      new AbortController().signal,
    );

    expect(lastMessages(create)).toEqual([
      { role: 'user', content: 'Can I get a California roll with no avocado' },
    ]);
  });

  it('si el cliente sí oyó parte de la respuesta, quedan como turnos separados', async () => {
    const create = jest
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve(stream('Perfect, anything else?')),
      )
      .mockImplementationOnce(() => Promise.resolve(stream('Got it.')));
    const conversation = build(create);

    await conversation.reply(
      'Can I get a California roll',
      handlers,
      new AbortController().signal,
    );
    conversation.noteInterruption('Perfect.');
    await conversation.reply(
      'and noodles',
      handlers,
      new AbortController().signal,
    );

    expect(lastMessages(create)).toEqual([
      { role: 'user', content: 'Can I get a California roll' },
      { role: 'assistant', content: 'Perfect.' },
      { role: 'user', content: 'and noodles' },
    ]);
  });

  it('un turno normal (sin corte) no se junta con el anterior', async () => {
    const create = jest
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve(stream('Perfect, anything else?')),
      )
      .mockImplementationOnce(() => Promise.resolve(stream('Got it.')));
    const conversation = build(create);

    await conversation.reply(
      'Can I get a California roll',
      handlers,
      new AbortController().signal,
    );
    await conversation.reply(
      'and noodles',
      handlers,
      new AbortController().signal,
    );

    expect(lastMessages(create)).toEqual([
      { role: 'user', content: 'Can I get a California roll' },
      { role: 'assistant', content: 'Perfect, anything else?' },
      { role: 'user', content: 'and noodles' },
    ]);
  });

  it('si se corta la respuesta a un "[silence]", lo que diga el cliente va en su propio mensaje', async () => {
    const create = jest
      .fn()
      .mockImplementationOnce(hangsUntilAborted)
      .mockImplementationOnce(() => Promise.resolve(stream('Sure.')));
    const conversation = build(create);

    const cut = new AbortController();
    const first = conversation.reply('[silence]', handlers, cut.signal);
    await Promise.resolve();
    cut.abort();
    await expect(first).rejects.toThrow();
    conversation.noteInterruption('');
    await conversation.reply(
      'Can I get a California roll',
      handlers,
      new AbortController().signal,
    );

    expect(lastMessages(create)).toEqual([
      { role: 'user', content: '[silence]' },
      { role: 'user', content: 'Can I get a California roll' },
    ]);
  });

  it('un aviso de pausa del sistema no se junta con lo que dijo el cliente', async () => {
    const create = jest
      .fn()
      .mockImplementationOnce(hangsUntilAborted)
      .mockImplementationOnce(() =>
        Promise.resolve(stream('Are you still there?')),
      );
    const conversation = build(create);

    const cut = new AbortController();
    const first = conversation.reply(
      'I want a hibachi chicken',
      handlers,
      cut.signal,
    );
    await Promise.resolve();
    cut.abort();
    await expect(first).rejects.toThrow();
    conversation.noteInterruption('');
    await conversation.reply('[pause]', handlers, new AbortController().signal);

    expect(lastMessages(create)).toEqual([
      { role: 'user', content: 'I want a hibachi chicken' },
      { role: 'user', content: '[pause]' },
    ]);
  });
});

describe('keepConfirmedName', () => {
  it.each([
    ['Carla', 'Carlos', 'Yes, Carla.', 'Carlos'],
    ['Meg', 'Nick', 'Yes, Meg', 'Nick'],
    ['Nick', 'Meat', "No. It's Nick.", 'Nick'],
    ['Nick', 'Meat', 'Yes. It is under Nick', 'Nick'],
    ['Carlos', 'Carlos', 'Yes', 'Carlos'],
    ['Ana', '', 'Ana', 'Ana'],
  ])('%s (preguntó %s, dijo "%s") → %s', (name, asked, said, expected) => {
    expect(keepConfirmedName(name, asked, said)).toBe(expected);
  });
});

describe('Conversation: confirm_order rechazado sin bucle (Harrison, Homewood 19 dic)', () => {
  it('al segundo rechazo igual ya no hay herramientas: el modelo le habla al cliente', async () => {
    const { say, create } = setup([
      {
        tools: [
          [
            'set_order_item',
            { line_number: 0, item_id: 1, quantity: 1, notes: '' },
          ],
        ],
      },
      { say: 'Perfect, anything else?' },
      // Sin lectura ni sí: confirm_order se rechaza por lo mismo dos veces.
      { tools: [['confirm_order', { customer_name: 'Harrison' }]] },
      { tools: [['confirm_order', { customer_name: 'Harrison' }]] },
      { say: 'Does that sound right?' },
    ]);
    await say('a california roll');
    const r = await say('Harrison');
    expect(r.heard).toBe('Does that sound right?');
    const last = create.mock.calls.at(-1) as unknown as [
      { tool_choice?: string },
    ];
    expect(last[0].tool_choice).toBe('none');
  });

  it('si se acaban las vueltas sin decir nada, nunca se queda callada', async () => {
    const loop = Array.from({ length: 8 }, () => ({
      tools: [['get_order', {}]] as [string, Record<string, unknown>][],
    }));
    const { say } = setup([
      {
        tools: [
          [
            'set_order_item',
            { line_number: 0, item_id: 1, quantity: 1, notes: '' },
          ],
        ],
      },
      { say: 'Perfect, anything else?' },
      ...loop,
    ]);
    await say('a california roll');
    const r = await say('hmm');
    expect(r.heard.trim().length).toBeGreaterThan(0);
  });
});

describe('Conversation: stream cancelado y transferencia fallida (Leeds 21 dic.)', () => {
  function build(create: jest.Mock) {
    return new Conversation(
      { chat: { completions: { create } } } as unknown as OpenAI,
      'test-model',
      'system',
      new OrderDraft(menu),
      { submit: jest.fn() },
      {
        callId: 'CA1',
        locationId: 1,
        customerPhone: '+10000000000',
        transferAvailable: true,
        caller: null,
        hours: null,
      },
      'Otoro, what can I get you?',
    );
  }

  it('un stream cancelado a media herramienta no la ejecuta ni sigue a otra vuelta', async () => {
    const controller = new AbortController();
    const create = jest.fn(() =>
      Promise.resolve(
        (async function* () {
          await Promise.resolve();
          yield {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      function: {
                        name: 'transfer_to_manager',
                        arguments: '{"reason":"Caller',
                      },
                    },
                  ],
                },
              },
            ],
          };
          // El cliente habló encima: se cancela y el SDK termina el stream sin error.
          controller.abort();
        })(),
      ),
    );
    const conversation = build(create);
    await expect(
      conversation.reply(
        'Transfer me.',
        { onToken: () => undefined, onLanguage: () => undefined },
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('tras una transferencia fallida, no se vuelve a transferir', async () => {
    const { client, create } = scriptedOpenAI([
      { tools: [['transfer_to_manager', { reason: 'again' }]] },
      { say: 'I can take your order now, or have someone call you back.' },
    ]);
    const conversation = build(create);
    void client;
    conversation.noteTransferFailed("I'm sorry, the manager couldn't pick up.");
    const r = await conversation.reply(
      'Transfer me.',
      { onToken: () => undefined, onLanguage: () => undefined },
      new AbortController().signal,
    );
    expect(r.transfer).toBe(false);
  });
});
