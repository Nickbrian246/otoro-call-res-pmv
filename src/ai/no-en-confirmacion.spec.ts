import type OpenAI from 'openai';
import { MenuItem } from '../menu/menu.entities';
import { OrderDraft } from '../orders/order-draft';
import { Conversation } from './conversation';

type Turn = { say?: string; tools?: [name: string, args: object][] };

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
  { id: 1, displayName: 'Chicken Bowl', price: 10 },
  { id: 2, displayName: 'Steak Bowl', price: 12 },
] as MenuItem[];

const READBACK =
  "Okay, let's confirm your order: one Chicken Bowl. Your total is ten dollars before tax. Does that sound right?";

function setup(script: Turn[], callerName?: string) {
  const { client, create } = scriptedOpenAI(script);
  const submit = jest.fn(() => Promise.resolve({ orderNumber: 111 }));
  const conversation = new Conversation(
    client,
    'test-model',
    'system',
    new OrderDraft(menu),
    { submit },
    {
      callId: 'CA1',
      locationId: 3,
      customerPhone: '+12059996189',
      transferAvailable: false,
      caller: callerName ? ({ name: callerName } as never) : null,
      hours: null,
    },
    'Otoro Hibachi, Homewood! What can I get you?',
  );
  const say = async (userText: string) => {
    let heard = '';
    const result = await conversation.reply(
      userText,
      { onToken: (t) => (heard += t), onLanguage: () => undefined },
      new AbortController().signal,
    );
    return { ...result, heard };
  };
  const toolResults = () => {
    const [{ messages }] = create.mock.calls.at(-1) as unknown as [
      { messages: { role: string; content: string }[] },
    ];
    return messages
      .filter((m) => m.role === 'tool')
      .map((m) => JSON.parse(m.content) as { ok: boolean; error?: string });
  };
  return { say, submit, conversation, toolResults };
}

describe('"No" al contestar la lectura del pedido (Homewood, 28 dic., pedido 111)', () => {
  it('"Yes. And yes." y luego "No." (se juntan): el sí no vale y no se confirma', async () => {
    const { say, conversation, submit, toolResults } = setup(
      [
        {
          tools: [
            [
              'set_order_item',
              { line_number: 0, item_id: 1, quantity: 1, notes: '' },
            ],
          ],
        },
        { say: 'Perfect, anything else?' },
        { say: READBACK },
        {
          tools: [
            ['set_customer_name', { customer_name: 'Adams' }],
            ['confirm_order', { customer_name: 'Adams' }],
          ],
        },
        { say: 'What would you like to change?' },
      ],
      'Adams',
    );
    await say('a chicken bowl');
    await say("that's it");
    expect(conversation.closingStep).toBe('readback');
    // "Yes. And yes." se atendió, y antes de que la IA contestara llegó "No." (se juntan en el mismo turno).
    conversation.noteCallerTurn('Yes. And yes.');
    expect(conversation.closingStep).toBe('name');
    conversation.noteCallerTurn('No.');
    expect(conversation.closingStep).toBe('readback');
    expect(conversation.answeringReadBack).toBe(true);
    await say('No.');
    expect(submit).not.toHaveBeenCalled();
    expect(toolResults().some((r) => r.ok === false)).toBe(true);
  });

  it('la frase fija queda en el historial y el pedido sigue sin confirmar', async () => {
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
      { say: READBACK },
    ]);
    await say('a chicken bowl');
    await say("that's it");
    conversation.noteWrongOrder(
      'Yes. No.',
      'Is there something wrong with the order?',
    );
    expect(conversation.closingStep).toBe('readback');
    expect(conversation.answeringReadBack).toBe(false);
  });

  it('"Is this under Adams?" → "No, it\'s Mike": ese turno no se confirma el pedido', async () => {
    const { say, submit, toolResults } = setup(
      [
        {
          tools: [
            [
              'set_order_item',
              { line_number: 0, item_id: 1, quantity: 1, notes: '' },
            ],
          ],
        },
        { say: 'Perfect, anything else?' },
        { say: READBACK },
        { say: 'Is this under Adams?' },
        {
          tools: [
            ['set_customer_name', { customer_name: 'Mike' }],
            ['confirm_order', { customer_name: 'Mike' }],
          ],
        },
        { say: 'Is this under Mike?' },
        { tools: [['confirm_order', { customer_name: 'Mike' }]] },
      ],
      'Adams',
    );
    await say('a chicken bowl');
    await say("that's it");
    await say('Yes.');
    const r = await say("No, it's Mike.");
    expect(r.heard).toBe('Is this under Mike?');
    expect(submit).not.toHaveBeenCalled();
    expect(toolResults().find((t) => t.ok === false)?.error).toMatch(
      /just said no/,
    );
    await say('Yes.');
    expect(submit).toHaveBeenCalled();
  });
});

describe('Notas al leer el pedido', () => {
  it('una lectura que no dice "no onions" ni la alergia no cuenta: se vuelve a leer', async () => {
    const { say, conversation } = setup([
      {
        tools: [
          [
            'set_order_item',
            {
              line_number: 0,
              item_id: 1,
              quantity: 1,
              notes: 'ALLERGY: sesame; no onions',
            },
          ],
        ],
      },
      { say: 'Perfect, anything else?' },
      { say: READBACK },
    ]);
    await say('a chicken bowl, no onions, I have a sesame allergy');
    await say("that's it");
    expect(conversation.closingStep).toBe('ordering');
  });

  it('la lectura con las notas en su platillo sí cuenta', async () => {
    const { say, conversation } = setup([
      {
        tools: [
          [
            'set_order_item',
            {
              line_number: 0,
              item_id: 1,
              quantity: 1,
              notes: 'ALLERGY: sesame; no onions',
            },
          ],
        ],
      },
      { say: 'Perfect, anything else?' },
      {
        say: "Okay, let's confirm your order: one Chicken Bowl with no onions, for the sesame allergy. Your total is ten dollars before tax. Does that sound right?",
      },
    ]);
    await say('a chicken bowl, no onions, I have a sesame allergy');
    await say("that's it");
    expect(conversation.closingStep).toBe('readback');
  });
});
