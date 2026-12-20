/**
 * Repetición de llamadas reales del 18 dic (auditoría de llamadas sin pedido): lo que dijo cada cliente, con sus
 * tiempos reales (segundos desde que se contestó), contra la sesión con un modelo falso que tarda 1.5 s.
 * Se mide cuántas veces se llamó al modelo grande y qué escuchó el cliente.
 */
import type { ReplyHandlers, ReplyResult } from '../ai/conversation';
import type { CallCommands } from '../telnyx/call-commands';
import { CallSession, ConversationLike, isOpener } from './call-session';

type Ev = [seconds: number, text: string, partial?: boolean];
type Call = { name: string; greetingEnds: number; events: Ev[] };

const MENU =
  /steak|shrimp|chicken|hibachi|combo|bowl|roll|rice|noodle|salmon|rangoon|wings|teriyaki|sushi|bento/i;

export const CALLS: Call[] = [
  {
    name: 'Prueba en vivo Tuscaloosa 19 dic 00:33 (sigue pidiendo sin pausa)',
    greetingEnds: 4.0,
    events: [
      [11.1, 'Hi. I would like to place an order for pickup.'],
      [12.3, 'Can I', true],
      [13.5, 'Can I get a steak', true],
      [14.9, 'Can I get a steak bowl?'],
    ],
  },
  {
    name: 'Prueba en vivo Tuscaloosa 19 dic 00:03 (cola "Please.")',
    greetingEnds: 4.0,
    events: [
      [9.0, 'Hi.'],
      [10.0, 'I would', true],
      [13.1, 'I would like to place an order for pickup.'],
      [14.3, 'Please.'],
      [20.3, 'Can I get a steak bowl too?'],
    ],
  },
  {
    name: 'Leeds 6:35 pm (+12057891501)',
    greetingEnds: 3.5,
    events: [
      [10.2, 'Place a order for pickup.'],
      [14.8, 'Need to place a order.'],
      [25.3, 'Can I do one pan and shrimp hibachi with white?'],
    ],
  },
  {
    name: 'Leeds 6:50 pm (+12055860880)',
    greetingEnds: 3.5,
    events: [
      [0.75, 'We', true],
      [4.8, 'We'],
      [8.9, 'I have a order for pickup.'],
      [13.5, 'I need to place the order for pickup.'],
    ],
  },
  {
    name: 'Hoover 5:30 pm (+12567869648)',
    greetingEnds: 3.5,
    events: [[12.4, 'I like to place an order.']],
  },
  {
    name: 'Hoover 5:38 pm (+12052531811)',
    greetingEnds: 3.5,
    events: [
      [9.7, 'I can do a to go order'],
      [20.5, 'Let me do a steak and shrimp.'],
    ],
  },
  {
    name: 'Hoover 6:31 pm (+12053942405)',
    greetingEnds: 3.3,
    events: [[12.7, 'Takeout.']],
  },
  {
    name: 'Hoover 5:16 pm (+12057041798)',
    greetingEnds: 3.3,
    events: [[10.0, 'I like to place a order for pickup.']],
  },
  {
    name: 'Leeds 7:30 pm (+12054130585)',
    greetingEnds: 3.5,
    events: [
      [9.9, 'Yes. I wanna order'],
      [13.4, 'the chicken and steak'],
      [15.0, 'hibachi combo.'],
    ],
  },
  {
    name: 'Leeds 6:14 pm (+12056155199)',
    greetingEnds: 3.5,
    events: [
      [0.5, 'It', true],
      [4.5, "It's virus."],
      [6.5, 'Texas State.'],
      [14.3, 'Can I get fried rice?'],
    ],
  },
];

export async function replay(call: Call) {
  const t0 = Date.now();
  const at = () => ((Date.now() - t0) / 1000).toFixed(1);
  const timeline: string[] = [];
  let modelCalls = 0;
  const speakImpl: CallCommands['speak'] = (_id, text) => {
    timeline.push(`${at()} IA: ${text}`);
    const ms = String(text).split(/\s+/).length * 330 + 600;
    setTimeout(() => session.onSpeakEnded(), ms);
    return Promise.resolve();
  };
  const commands: CallCommands = {
    answer: () => Promise.resolve(),
    speak: (...a) => speakImpl(...a),
    startTranscription: () => Promise.resolve(),
    stopTranscription: () => Promise.resolve(),
    transfer: () => Promise.resolve(),
    hangup: () => Promise.resolve(),
    stopRecording: () => Promise.resolve(),
  };
  const conversation: ConversationLike = {
    language: 'en',
    hasItems: false,
    noteAside: () => undefined,
    reply(text: string, h: ReplyHandlers, signal: AbortSignal) {
      modelCalls++;
      timeline.push(`${at()} → modelo grande: "${text}"`);
      const spoken = MENU.test(text)
        ? 'Perfect, anything else?'
        : 'Of course, what can I get started for you?';
      return new Promise<ReplyResult>((resolve, reject) => {
        const t = setTimeout(() => {
          h.onToken(spoken);
          resolve({ spoken, endCall: false, transfer: false });
        }, 1500);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('aborted'));
        });
      });
    },
  };
  const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
  const session: CallSession = new CallSession(
    { callControlId: 'v3:r', from: '+1', to: '+2' },
    {
      commands,
      startConversation: () => Promise.resolve(conversation),
      greeting: 'Otoro Hibachi, Leeds. What can I get you?',
      voice: { en: voice, es: voice },
      stt: {
        engine: 'Deepgram',
        model: 'deepgram/nova-3',
        utteranceEndMs: 700,
      },
      silenceMs: 0,
      pauseMs: 0,
      replyDelayMs: 500,
      hangupGraceMs: 0,
      transferTarget: () => Promise.resolve(null),
      log: (l) => {
        if (
          /ruido durante el saludo|IA chica|otra apertura|siguió hablando tras la apertura/.test(
            l,
          )
        )
          timeline.push(`${at()}   (${l.replace(/^\[[^\]]+\]\s*/, '')})`);
      },
      error: () => undefined,
    },
  );
  // El saludo lo manda onAnswered; su fin de voz llega a greetingEnds (no al calcularlo por palabras).
  const realSpeak: CallCommands['speak'] = (...a) => speakImpl(...a);
  let first = true;
  commands.speak = (...a) => {
    if (first) {
      first = false;
      timeline.push(`${at()} IA: ${String(a[1])} (saludo)`);
      setTimeout(() => session.onSpeakEnded(), call.greetingEnds * 1000);
      return Promise.resolve();
    }
    return realSpeak(...a);
  };
  session.onAnswered();
  for (const [s, text] of call.events) {
    await jest.advanceTimersByTimeAsync(s * 1000 - (Date.now() - t0));
    const partial = call.events.find((e) => e[0] === s && e[1] === text)?.[2];
    if (!partial) timeline.push(`${at()} CLIENTE: ${text}`);
    session.onTranscript(text, !partial);
  }
  await jest.advanceTimersByTimeAsync(8000);
  session.dispose();
  const iaLines = timeline.filter((l) => / IA: /.test(l) && !/saludo/.test(l));
  return { modelCalls, iaLines: iaLines.length, timeline };
}

describe('Repetición de llamadas reales (apertura con IA chica)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('isOpener: aperturas sí, pedidos y ruido no', () => {
    for (const t of [
      'Can I place an order?',
      'I have a order for pickup.',
      'Need to place a order.',
      'I can do a to go order',
      'Takeout.',
      'To go order.',
      'Can you take my order?',
      'Hi, can I order for pickup please?',
      'Quiero hacer un pedido para llevar',
    ])
      expect([t, isOpener(t)]).toEqual([t, true]);
    for (const t of [
      'Can I get a order of wings for a pickup?',
      'Let me do a steak and shrimp.',
      'Pickup. Name, Justin.',
      'Do you guys do pickup?',
      'Sushi.',
      'Hotel.',
      "It's virus.",
    ])
      expect([t, isOpener(t)]).toEqual([t, false]);
  });

  const report: string[] = [];
  for (const call of CALLS) {
    it(call.name, async () => {
      const r = await replay(call);
      report.push(
        `\n=== ${call.name} — modelo grande: ${r.modelCalls} veces, respuestas de la IA: ${r.iaLines}\n` +
          r.timeline.join('\n'),
      );
      // Nunca más de una respuesta a la apertura, y ninguna llamada al modelo grande por una apertura sola.
      const goAhead = r.timeline.filter(
        (l) =>
          /Sure, go ahead|what can I get started/i.test(l) && / IA: /.test(l),
      );
      expect(goAhead.length).toBeLessThanOrEqual(1);
      const openerToModel = r.timeline.filter(
        (l) => /modelo grande/.test(l) && isOpener(l.split('"')[1] ?? ''),
      );
      expect(openerToModel).toEqual([]);
    });
  }
  afterAll(() => {
    if (process.env.REPLAY_REPORT)
      process.stdout.write(report.join('\n') + '\n');
  });
});

describe('Hoover 19 dic 4:45 pm: "Hello?" durante la apertura no deja el candado puesto', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('lo que pide después de "Sure, go ahead." se contesta en segundos, no 100 s después', async () => {
    const r = await replay({
      name: 'Hoover 4:45 pm (+12055685069)',
      greetingEnds: 3.3,
      events: [
        [15.0, "I'd like to place a order for pickup."],
        [16.7, 'Hello?'],
        [28.4, "I'd like", true],
        [30.2, 'a chicken and shrimp combo with fried rice.'],
        [48.1, 'A steak and shrimp combo with fried rice.'],
        [60.2, 'And a chicken and shrimp combo with white rice.'],
        [72.9, "And that's it."],
      ],
    });
    const firstOrder = r.timeline.find(
      (l) => /modelo grande/.test(l) && /chicken and shrimp combo/i.test(l),
    );
    expect(firstOrder).toBeDefined();
    expect(parseFloat(firstOrder!)).toBeLessThan(36);
    // Cada cosa que pidió llegó al modelo grande antes de que dijera "that's it".
    const steak = r.timeline.find(
      (l) => /modelo grande/.test(l) && /steak and shrimp/i.test(l),
    );
    expect(steak && parseFloat(steak)).toBeLessThan(55);
  });
});
