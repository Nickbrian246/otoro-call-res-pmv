import type {
  CallLanguage,
  ReplyHandlers,
  TurnKind,
  ReplyResult,
} from '../ai/conversation';
import { decodeClientState } from '../telnyx/client-state';
import type { CallCommands } from '../telnyx/call-commands';
import {
  ASKS_NAME,
  isReaffirm,
  CallSession,
  ConversationLike,
  isFiller,
  isHello,
  lastQuestionOf,
  HELLO_GRACE_MS,
  HELLO_WAIT_MS,
  isListeningAck,
  isQuestion,
  isShortAck,
  looksUnfinished,
  PARTIAL_STALE_MS,
  KEEPALIVE_IDLE_MS,
} from './call-session';
import { SentenceChunker } from './sentence-chunker';

type Step = {
  tokens: string[];
  result?: Partial<ReplyResult>;
  language?: CallLanguage;
};

function setup(
  script: Step[],
  transferTarget: string | null = '+12055550100',
  silenceMs = 0,
  pauseMs = 0,
  replyDelayMs = 0,
  hasItems?: boolean,
  directToManager = false,
  recording = false,
) {
  const received: string[] = [];
  const calls: [string, ...unknown[]][] = [];
  const commands: CallCommands = {
    answer: (...args) => (calls.push(['answer', ...args]), Promise.resolve()),
    speak: (...args) => (calls.push(['speak', ...args]), Promise.resolve()),
    startTranscription: (...args) => (
      calls.push(['startTranscription', ...args]),
      Promise.resolve()
    ),
    stopTranscription: (...args) => (
      calls.push(['stopTranscription', ...args]),
      Promise.resolve()
    ),
    transfer: (...args) => (
      calls.push(['transfer', ...args]),
      Promise.resolve()
    ),
    hangup: (...args) => (calls.push(['hangup', ...args]), Promise.resolve()),
    stopRecording: (...args) => (
      calls.push(['stopRecording', ...args]),
      Promise.resolve()
    ),
  };
  const conversation: ConversationLike = {
    language: 'en',
    ...(hasItems === undefined ? {} : { hasItems }),
    reply(text: string, handlers: ReplyHandlers): Promise<ReplyResult> {
      received.push(text);
      const step = script.shift();
      if (!step) throw new Error('guion agotado');
      if (step.language) handlers.onLanguage(step.language);
      step.tokens.forEach((token) => handlers.onToken(token));
      return Promise.resolve({
        spoken: step.tokens.join(''),
        endCall: false,
        transfer: false,
        ...step.result,
      });
    },
  };
  const voice = (lang: string) => ({
    sttLanguage: lang,
    ttsLanguage: `${lang}-US`,
    ttsVoice: `Voice.${lang}`,
  });
  const session = new CallSession(
    { callControlId: 'v3:abc', from: '+12055551111', to: '+12055552222' },
    {
      commands,
      startConversation: () => Promise.resolve(conversation),
      greeting: 'Otoro, what can I get you?',
      voice: { en: voice('en'), es: voice('es') },
      stt: {
        engine: 'Deepgram',
        model: 'deepgram/nova-3',
        utteranceEndMs: 700,
      },
      silenceMs,
      pauseMs,
      replyDelayMs,
      hangupGraceMs: 0,
      transferTarget: () => Promise.resolve(transferTarget),
      directToManager,
      recording,
      log: () => undefined,
      error: () => undefined,
    },
  );
  const spoken = () =>
    calls.filter(([name]) => name === 'speak').map(([, , text]) => text);
  const names = () => calls.map(([name]) => name);
  return { session, calls, spoken, names, received, conversation };
}

describe('CallSession', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it('saluda, escucha y habla por oraciones', async () => {
    const { session, spoken, calls } = setup([
      { tokens: ['Two California ', 'Rolls. Anything ', 'else?'] },
    ]);
    session.onAnswered();
    await session.idle();
    expect(spoken()).toEqual(['Otoro, what can I get you?']);
    expect(calls[1]).toEqual([
      'startTranscription',
      'v3:abc',
      {
        engine: 'Deepgram',
        model: 'deepgram/nova-3',
        language: 'en',
        utteranceEndMs: 700,
        interimResults: true,
      },
    ]);

    session.onTranscript('uh', false); // resultado parcial: se ignora
    session.onTranscript('two california rolls', true);
    await session.idle();
    expect(spoken().slice(1)).toEqual([
      'Two California Rolls.',
      'Anything else?',
    ]);
  });

  it('un parcial que nunca recibe su final se toma como final (la IA no se queda callada)', async () => {
    const { session, received } = setup([{ tokens: ['Anything else?'] }]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    session.onTranscript('One shrimp bowl.', false); // Deepgram no manda el final
    await wait(PARTIAL_STALE_MS - 300);
    await session.idle();
    expect(received).toEqual([]);
    await wait(400);
    await session.idle();
    expect(received).toEqual(['One shrimp bowl.']);
    // Si el final llega tarde, no se repite.
    session.onTranscript('One shrimp bowl.', true);
    await session.idle();
    expect(received).toEqual(['One shrimp bowl.']);
  });

  it('si el final tardío trae algo más, solo se manda lo nuevo', async () => {
    const { session, received } = setup([
      { tokens: ['Anything else?'] },
      { tokens: ['Got it.'] },
    ]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    session.onTranscript('One shrimp bowl', false);
    await wait(PARTIAL_STALE_MS + 100);
    await session.idle();
    session.onTranscript('One shrimp bowl with no onions.', true);
    await session.idle();
    expect(received).toEqual(['One shrimp bowl', 'with no onions.']);
  });

  it('si llega el final a tiempo, el parcial no se manda dos veces', async () => {
    const { session, received } = setup([{ tokens: ['Anything else?'] }]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    session.onTranscript('One shrimp', false);
    session.onTranscript('One shrimp bowl.', true);
    await session.idle();
    await wait(PARTIAL_STALE_MS + 100);
    await session.idle();
    expect(received).toEqual(['One shrimp bowl.']);
  });

  it('cuelga hasta que Telnyx termina de decir la despedida', async () => {
    const { session, names } = setup([
      { tokens: ['Thanks, bye!'], result: { endCall: true } },
    ]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded(); // terminó el saludo
    session.onTranscript("that's all", true);
    await session.idle();
    expect(names()).not.toContain('hangup');

    session.onSpeakEnded();
    await session.idle();
    expect(names().at(-1)).toBe('hangup');
  });

  it('cambia STT y voz al pasar a español', async () => {
    const { session, calls } = setup([
      { tokens: ['Claro, ¿qué le gustaría?'], language: 'es' },
    ]);
    session.onAnswered();
    await session.idle();
    session.onTranscript('español por favor', true);
    await session.idle();
    expect(calls.slice(2).map(([name, , arg]) => [name, arg])).toEqual([
      ['stopTranscription', undefined],
      [
        'startTranscription',
        {
          engine: 'Deepgram',
          model: 'deepgram/nova-3',
          language: 'es',
          utteranceEndMs: 700,
          interimResults: true,
        },
      ],
      ['speak', 'Claro, ¿qué le gustaría?'],
    ]);
    const lastSpeak = calls.at(-1)!;
    expect(lastSpeak[3]).toMatchObject({
      voice: 'Voice.es',
      language: 'es-US',
    });
  });

  it('transfiere al gerente al terminar de hablar y retoma si no contesta', async () => {
    const { session, calls, names, spoken } = setup([
      {
        tokens: ["One moment, I'll connect you with a manager."],
        result: { transfer: true },
      },
    ]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    session.onTranscript('let me talk to a manager', true);
    await session.idle();
    session.onSpeakEnded();
    await session.idle();

    const transfer = calls.find(([name]) => name === 'transfer')!;
    expect(transfer[2]).toMatchObject({
      to: '+12055550100',
      from: '+12055552222',
    });
    const state = decodeClientState<{ transferOf: string }>(
      (transfer[2] as { targetLegClientState: string }).targetLegClientState,
    );
    expect(state).toEqual({ transferOf: 'v3:abc', attempt: 1 });
    expect(names()).toContain('stopTranscription');

    // Mientras se transfiere, lo que se oiga no lo contesta la IA.
    session.onTranscript('hello?', true);
    await session.idle();

    session.onTransferFailed();
    await session.idle();
    expect(spoken().at(-1)).toMatch(
      /couldn't get to the phone in time.*happy to take your order/,
    );
    // No contestó: se vuelve a escuchar normal y no se cuelga (decisión de Nick, 22 dic).
    session.onSpeakEnded();
    await new Promise((r) => setTimeout(r, 30));
    await session.idle();
    expect(names()).not.toContain('hangup');
    expect(names().filter((n) => n === 'startTranscription')).toHaveLength(2);
  });

  it('la grabación sigue durante la transferencia: nunca se detiene al transferir (23 dic.)', async () => {
    for (const recording of [true, false]) {
      const { session, names } = setup(
        [
          {
            tokens: ["One moment, I'll connect you with a manager."],
            result: { transfer: true },
          },
        ],
        '+12055550100',
        0,
        0,
        0,
        undefined,
        false,
        recording,
      );
      session.onAnswered();
      await session.idle();
      session.onSpeakEnded();
      session.onTranscript('manager please', true);
      await session.idle();
      session.onSpeakEnded();
      await session.idle();
      const n = names();
      expect(n).not.toContain('stopRecording');
      expect(n).toContain('transfer');
      session.dispose();
    }
  });

  it('call.bridged (timbrando) no da la transferencia por hecha; si no contesta, avisa y cuelga', async () => {
    const { session, names, spoken } = setup([
      {
        tokens: ["One moment, I'll connect you with a manager."],
        result: { transfer: true },
      },
    ]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    session.onTranscript('manager please', true);
    await session.idle();
    session.onSpeakEnded();
    await session.idle();
    expect(names()).toContain('transfer');

    session.onBridged(); // empieza a timbrar
    expect(session.isEnded).toBe(false);
    session.onTransferFailed('no contestó (timeout)');
    await session.idle();
    expect(spoken().at(-1)).toMatch(
      /couldn't get to the phone in time.*happy to take your order/,
    );
  });

  it('cuando el gerente contesta (call.answered de su pierna) la sesión termina', async () => {
    const { session, names } = setup([
      {
        tokens: ["One moment, I'll connect you with a manager."],
        result: { transfer: true },
      },
    ]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    session.onTranscript('manager please', true);
    await session.idle();
    session.onSpeakEnded();
    await session.idle();
    session.onBridged();
    session.onTransferAnswered();
    expect(session.isEnded).toBe(true);
    // Si después cuelga la pierna del gerente, ya no se dice nada.
    session.onTransferFailed();
    await session.idle();
    expect(names().filter((n) => n === 'speak').length).toBeGreaterThan(0);
    expect(names().at(-1)).not.toBe('hangup');
  });

  it('si el cliente habla encima, la siguiente respuesta corta el audio pendiente', async () => {
    const { session, calls } = setup([
      { tokens: ['We have sushi, bowls and combos. '] },
      { tokens: ['Sure.'] },
    ]);
    session.onAnswered();
    await session.idle();
    session.onTranscript('what do you have', true);
    await session.idle();
    session.onTranscript('sushi', true); // la respuesta anterior sigue sonando
    await session.idle();
    expect(calls.at(-1)?.[3]).toMatchObject({ stop: 'all' });
  });

  it('un parcial de 3+ palabras mientras habla marca el corte; uno de 1 palabra no', async () => {
    const { session, calls } = setup([
      { tokens: ['We have sushi, bowls and combos. '] },
      { tokens: ['Sure.'] },
    ]);
    session.onAnswered();
    await session.idle();
    session.onTranscript('what do you have', true);
    await session.idle();
    session.onTranscript('mm', false); // ruido: no corta
    session.onTranscript('can I get', false); // empezó a hablar (3 palabras): corta
    session.onTranscript('can I get sushi', true);
    await session.idle();
    expect(calls.at(-1)?.[3]).toMatchObject({ stop: 'all' });
  });
  it('si el cliente sigue hablando antes de oír la respuesta, avisa que no oyó nada (para juntar sus frases)', async () => {
    const { session, conversation, received, spoken } = setup([]);
    const heard: string[] = [];
    conversation.noteInterruption = (text: string) => heard.push(text);
    let first = true;
    conversation.reply = (text, handlers, signal) => {
      received.push(text);
      if (first) {
        first = false;
        // El modelo tarda: el cliente vuelve a hablar antes de que salga algo.
        return new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      }
      handlers.onToken('Perfect, anything else?');
      return Promise.resolve({
        spoken: 'Perfect, anything else?',
        endCall: false,
        transfer: false,
      });
    };
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded(); // el cliente oyó el saludo completo
    session.onTranscript('I want a hibachi chicken', true);
    await Promise.resolve();
    session.onTranscript('and', false); // siguió hablando: se cancela la respuesta
    session.onTranscript('and shrimp', true);
    await session.idle();
    expect(received).toEqual(['I want a hibachi chicken', 'and shrimp']);
    expect(heard).toEqual(['']);
    expect(spoken().at(-1)).toBe('Perfect, anything else?');
  });
});

describe('CallSession: frase a medias', () => {
  it('"Can I get" espera a que termine la frase y contesta una sola vez', async () => {
    const { session, received } = setup([
      { tokens: ['Perfect, anything else?'] },
    ]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    session.onTranscript('Can I get', true);
    await new Promise((r) => setTimeout(r, 300));
    expect(received).toEqual([]); // no le habla encima
    session.onTranscript('a hibachi chicken.', true);
    await new Promise((r) => setTimeout(r, 50));
    await session.idle();
    expect(received).toEqual(['Can I get a hibachi chicken.']);
  });
});

describe('CallSession: sigue pidiendo encima de "Anything else?"', () => {
  it('no dice nada ("Oh, sorry, go ahead." se quitó): lo deja hablar y contesta cuando termina', async () => {
    const { session, spoken, received } = setup([
      { tokens: ['Perfect, anything else?'] },
      { tokens: ['Perfect, anything else?'] },
    ]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded(); // saludo
    session.onTranscript('a chicken bowl', true);
    await session.idle();
    // Todavía suena "Perfect, anything else?" y el cliente sigue pidiendo.
    session.onTranscript('and two spring', false);
    session.onTranscript('and two spring rolls please', false);
    await Promise.resolve();
    expect(spoken()).not.toContain('Oh, sorry, go ahead.');
    session.onTranscript('and two spring rolls please', true);
    await session.idle();
    expect(received).toEqual(['a chicken bowl', 'and two spring rolls please']);
  });

  it('no lo dice si la IA estaba diciendo otra cosa', async () => {
    const { session, spoken } = setup([
      { tokens: ["Okay, let's confirm your order: one chicken bowl."] },
      { tokens: ['Sure.'] },
    ]);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    session.onTranscript('that is all', true);
    await session.idle();
    session.onTranscript('wait one more thing', false);
    await Promise.resolve();
    expect(spoken()).not.toContain('Oh, sorry, go ahead.');
  });
});

describe('CallSession: el cliente habla mientras suena "One moment…" (transferencia)', () => {
  const transferStep = {
    tokens: ["One moment, I'll connect you with a manager."],
    result: { transfer: true },
  };

  async function askForManager(t: ReturnType<typeof setup>) {
    t.session.onAnswered();
    await t.session.idle();
    t.session.onSpeakEnded(); // saludo
    t.session.onTranscript('let me talk to a manager', true);
    await t.session.idle(); // ya mandó "One moment…" y espera que termine de sonar
  }

  it('un "Hello?" (final) no cancela la transferencia', async () => {
    const t = setup([transferStep]);
    await askForManager(t);
    t.session.onTranscript('Hello?', true);
    await t.session.idle();
    expect(t.received).toEqual(['let me talk to a manager']); // no se volvió turno nuevo
    t.session.onSpeakEnded();
    await t.session.idle();
    expect(t.names().filter((n) => n === 'transfer')).toHaveLength(1);
  });

  it('un parcial tampoco corta la voz ni cancela', async () => {
    const t = setup([transferStep]);
    await askForManager(t);
    const speaks = t.spoken().length;
    t.session.onTranscript('hello are you there', false);
    await t.session.idle();
    expect(t.spoken()).toHaveLength(speaks); // no dijo "Oh, sorry, go ahead." ni nada
    t.session.onSpeakEnded();
    await t.session.idle();
    expect(t.names().filter((n) => n === 'transfer')).toHaveLength(1);
  });

  it('sin gerente disponible, sigue el flujo de transferencia fallida', async () => {
    const t = setup([transferStep], null);
    await askForManager(t);
    t.session.onTranscript('Hello?', true);
    t.session.onSpeakEnded();
    await t.session.idle();
    await t.session.idle(); // la transferencia fallida encola su frase al correr
    expect(t.names()).not.toContain('transfer');
    expect(t.spoken().at(-1)).toMatch(
      /couldn't get to the phone in time.*happy to take your order/,
    );
  });

  it('lo que diga el cliente justo al empezar la transferencia no pide otra (Leeds, 21 dic.)', async () => {
    const t = setup([transferStep, transferStep]);
    await askForManager(t);
    t.session.onSpeakEnded(); // termina "One moment…": arranca la transferencia
    t.session.onTranscript('Hello?', true); // antes de que salga el comando
    await t.session.idle();
    await new Promise((r) => setTimeout(r, 30));
    await t.session.idle();
    expect(t.received).toEqual(['let me talk to a manager']);
    expect(t.names().filter((n) => n === 'transfer')).toHaveLength(1);
  });

  it('el colgado de la pierna de otro intento no cuenta como "no contestó"', async () => {
    const t = setup([transferStep]);
    await askForManager(t);
    t.session.onSpeakEnded();
    await t.session.idle();
    const speaks = t.spoken().length;
    t.session.onTransferFailed('no contestó (originator_cancel)', 7);
    await t.session.idle();
    expect(t.spoken()).toHaveLength(speaks); // no dijo "couldn't get to the phone"
    expect(t.names()).not.toContain('hangup');
    // La pierna del intento actual sí cuenta.
    t.session.onTransferFailed('no contestó (timeout)', 1);
    await t.session.idle();
    expect(t.spoken().at(-1)).toMatch(
      /couldn't get to the phone in time.*happy to take your order/,
    );
  });

  it('no transfiere dos veces si termina la voz y luego vence el tope', async () => {
    const t = setup([transferStep]);
    await askForManager(t);
    t.session.onSpeakEnded();
    await t.session.idle();
    await new Promise((r) => setTimeout(r, 2_000 + 45 * 75 + 200));
    await t.session.idle();
    expect(t.names().filter((n) => n === 'transfer')).toHaveLength(1);
  }, 10_000);

  it('colgar pendiente sí se cancela si el cliente habla (sin cambios)', async () => {
    const t = setup([
      { tokens: ['Thank you! Have a great day!'], result: { endCall: true } },
      { tokens: ['Sure, what else?'] },
    ]);
    t.session.onAnswered();
    await t.session.idle();
    t.session.onSpeakEnded();
    t.session.onTranscript("that's all", true);
    await t.session.idle();
    t.session.onTranscript('wait, one more thing', true);
    await t.session.idle();
    t.session.onSpeakEnded();
    t.session.onSpeakEnded();
    await t.session.idle();
    expect(t.received).toEqual(["that's all", 'wait, one more thing']);
    expect(t.names()).not.toContain('hangup');
  });
});

describe('CallSession: supresión de ruido', () => {
  it('al contestar activa la supresión de ruido del cliente con el motor configurado', async () => {
    const started: [string, string][] = [];
    const { session, calls } = setup([]);
    const s = session as unknown as {
      deps: { noiseSuppression?: string; commands: CallCommands };
    };
    s.deps.noiseSuppression = 'Krisp';
    s.deps.commands.startSuppression = (id, engine) => (
      started.push([id, engine]),
      Promise.resolve()
    );
    session.onAnswered();
    await session.idle();
    expect(started).toEqual([['v3:abc', 'Krisp']]);
    expect(calls.some(([n]) => n === 'speak')).toBe(true);
  });

  it('si falla la supresión de ruido, la llamada sigue (saluda y escucha)', async () => {
    const { session, names } = setup([]);
    const s = session as unknown as {
      deps: { noiseSuppression?: string; commands: CallCommands };
    };
    s.deps.noiseSuppression = 'Krisp';
    s.deps.commands.startSuppression = () => Promise.reject(new Error('422'));
    session.onAnswered();
    await session.idle();
    expect(names()).toEqual(['speak', 'startTranscription']);
  });
});

describe('isQuestion', () => {
  it('una pregunta de verdad espera; "anything else?" no', () => {
    expect(isQuestion('Which roll did you want?')).toBe(true);
    expect(isQuestion('¿Con arroz frito?')).toBe(true);
    expect(isQuestion('Perfect, anything else?')).toBe(false);
    expect(isQuestion('Mm-hm.')).toBe(false);
    expect(isQuestion('Got it, what else?')).toBe(false);
    expect(isQuestion('¿Algo más?')).toBe(false);
  });
});

describe('isListeningAck', () => {
  it('reconoce "Mm-hm." y "Ajá."', () => {
    expect(isListeningAck('Mm-hm.')).toBe(true);
    expect(isListeningAck('Ajá.')).toBe(true);
    expect(isListeningAck('Perfect, anything else?')).toBe(false);
  });
});

describe('CallSession: silencio', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('tras el silencio pregunta una vez; si el cliente habla, se reinicia', async () => {
    const { session, received } = setup(
      [{ tokens: ['Is that all for you?'] }, { tokens: ['Got it.'] }],
      null,
      30,
    );
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded(); // terminó el saludo
    await wait(50);
    await session.idle();
    expect(received).toEqual(['[silence]']);
    session.onTranscript('one edamame', true); // habla antes de que se vuelva a cumplir
    session.onSpeakEnded();
    await session.idle();
    expect(received).toEqual(['[silence]', 'one edamame']);
  });

  it('tras "Got it." espera la pausa corta y luego manda [pause]', async () => {
    const { session, received } = setup(
      [{ tokens: ['Got it.'] }, { tokens: ['Anything else?'] }],
      null,
      10_000,
      30,
    );
    session.onAnswered();
    await session.idle();
    session.onTranscript('a chicken bowl', true);
    await session.idle();
    session.onSpeakEnded(); // terminó "Got it."
    await wait(50);
    await session.idle();
    expect(received).toEqual(['a chicken bowl', '[pause]']);
  });

  it('junta los pedazos de una frase y contesta una vez cuando se calla', async () => {
    const { session, received } = setup(
      [{ tokens: ['Got it.'] }],
      null,
      0,
      0,
      30,
    );
    session.onAnswered();
    await session.idle();
    session.onTranscript('Can I get,', true);
    session.onTranscript('uh', true); // muletilla: sigue pensando
    session.onTranscript('a sesame chicken', true);
    await wait(150);
    await session.idle();
    expect(received).toEqual(['Can I get, a sesame chicken']);
  });

  it('con silenceMs 0 nunca pregunta', async () => {
    const { session, received } = setup([], null, 0);
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    await wait(20);
    expect(received).toEqual([]);
  });
});

describe('SentenceChunker', () => {
  it('corta en fin de oración y entrega el resto al final', () => {
    const out: string[] = [];
    const chunker = new SentenceChunker((s) => out.push(s));
    for (const token of ['Hi', ' there! Six', ' dollars', ' fifty', '. Name'])
      chunker.push(token);
    expect(out).toEqual(['Hi there!', 'Six dollars fifty.']);
    chunker.push('?');
    chunker.end();
    expect(out).toEqual(['Hi there!', 'Six dollars fifty.', 'Name?']);
  });

  it('no corta "2.50" ni textos largos a la mitad de una palabra', () => {
    const out: string[] = [];
    const chunker = new SentenceChunker((s) => out.push(s));
    chunker.push('It is 2.50 total');
    chunker.push(' word'.repeat(60));
    chunker.end();
    expect(out[0].startsWith('It is 2.50 total')).toBe(true);
    expect(
      out
        .join(' ')
        .split(' ')
        .every((w) => w.length > 0),
    ).toBe(true);
    expect(out.length).toBeGreaterThan(1);
  });
});

describe('muletillas y frases a medias', () => {
  it('reconoce muletillas', () => {
    expect(isFiller('uh')).toBe(true);
    expect(isFiller('Um...')).toBe(true);
    expect(isFiller('eh')).toBe(true);
    expect(isFiller('uh chicken')).toBe(false);
  });
  it('detecta frases que se quedaron a medias', () => {
    expect(looksUnfinished('Yeah. Can I get,')).toBe(true);
    expect(looksUnfinished('a chicken bowl with')).toBe(true);
    expect(looksUnfinished('can I get')).toBe(true);
    expect(looksUnfinished('Sesame chicken.')).toBe(false);
  });
  it('un "No." solo es respuesta completa; "no" a media frase sigue a medias (Homewood 19 dic 3:41)', () => {
    for (const t of ['No.', 'no', 'Nope.', 'No, thank you.', 'No. No.'])
      expect([t, looksUnfinished(t)]).toEqual([t, false]);
    for (const t of ['with no', 'Can I get it with no', 'extra rice and no'])
      expect([t, looksUnfinished(t)]).toEqual([t, true]);
  });
});

describe('CallSession: nadie contesta', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const run = async (hasItems: boolean) => {
    const t = setup(
      [
        { tokens: ['Are you still there?'] },
        { tokens: ['Are you still there?'] },
      ],
      null,
      20,
      0,
      0,
      hasItems,
    );
    t.session.onAnswered();
    await t.session.idle();
    for (let i = 0; i < 3; i++) {
      t.session.onSpeakEnded();
      await wait(50);
      await t.session.idle();
    }
    t.session.onSpeakEnded(); // terminó la despedida, si la hubo
    await t.session.idle();
    return t;
  };

  it('con el pedido vacío, tras dos avisos se despide y cuelga', async () => {
    const { received, spoken, names } = await run(false);
    expect(received).toEqual(['[silence]', '[silence]']);
    expect(spoken().at(-1)).toMatch(/can't hear anyone/);
    expect(names()).toContain('hangup');
  });

  it('con platillos espera más (unos 18 s) antes de colgar', async () => {
    const { names, session } = await run(true);
    expect(names()).not.toContain('hangup');
    await wait(140);
    await session.idle();
    session.onSpeakEnded();
    await session.idle();
    expect(names()).toContain('hangup');
  });
});

describe('silencio con gerente disponible', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it('tras dos avisos sin respuesta, avisa y transfiere al gerente', async () => {
    const t = setup(
      [
        { tokens: ['Are you still there?'] },
        { tokens: ['Are you still there?'] },
      ],
      '+12055550100',
      20,
      0,
      0,
      true,
    );
    t.session.onAnswered();
    await t.session.idle();
    for (let i = 0; i < 3; i++) {
      t.session.onSpeakEnded();
      await wait(60);
      await t.session.idle();
    }
    t.session.onSpeakEnded();
    await t.session.idle();
    expect(t.received).toEqual(['[silence]', '[silence]']);
    expect(t.spoken().at(-1)).toMatch(/transferring you to a manager/);
    expect(t.names()).toContain('transfer');
    expect(t.names()).not.toContain('hangup');
  });
});

describe('isShortAck', () => {
  it('cuenta respuestas cortas que no son pregunta', () => {
    expect(isShortAck('Certainly.')).toBe(true);
    expect(isShortAck('Sure thing!')).toBe(true);
    expect(isShortAck('Go ahead, what else?')).toBe(false);
    expect(
      isShortAck(
        'The teriyaki chicken bowl comes with rice, vegetables and our house teriyaki sauce.',
      ),
    ).toBe(false);
    expect(isShortAck('Perfect, two California Rolls.')).toBe(true);
  });
});

describe('CallSession: despedida', () => {
  it('cuelga 2 s después de despedirse, salvo que el cliente hable', async () => {
    jest.useFakeTimers();
    try {
      const calls: string[] = [];
      const session = new CallSession(
        { callControlId: 'v3:x', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: () => (calls.push('speak'), Promise.resolve()),
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => (calls.push('hangup'), Promise.resolve()),
          },
          startConversation: () =>
            Promise.resolve({
              language: 'en' as const,
              reply: (_t: string, h: ReplyHandlers) => {
                h.onToken('Thank you, Nick! Have a great day!');
                return Promise.resolve({
                  spoken: 'Thank you, Nick! Have a great day!',
                  endCall: true,
                  transfer: false,
                });
              },
            }),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          transferTarget: () => Promise.resolve(null),
          log: () => undefined,
          error: () => undefined,
        },
      );
      session.onAnswered();
      await jest.runOnlyPendingTimersAsync();
      session.onSpeakEnded();
      session.onTranscript('yes', true);
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded(); // las dos frases de la despedida
      session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(1_500);
      expect(calls).not.toContain('hangup');
      await jest.advanceTimersByTimeAsync(600);
      expect(calls).toContain('hangup');
    } finally {
      jest.useRealTimers();
    }
  });

  it('pedido confirmado: termina la despedida y cuelga, aunque el cliente pida algo más', async () => {
    jest.useFakeTimers();
    try {
      const calls: string[] = [];
      const conversation = {
        language: 'en' as const,
        orderConfirmed: false,
        reply: (_t: string, h: ReplyHandlers) => {
          conversation.orderConfirmed = true;
          h.onToken(
            'Thank you, Nick! It will be ready in about 10 to 15 minutes. Have a great day!',
          );
          return Promise.resolve({
            spoken:
              'Thank you, Nick! It will be ready in about 10 to 15 minutes. Have a great day!',
            endCall: true,
            transfer: false,
          });
        },
      };
      const session = new CallSession(
        { callControlId: 'v3:x', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: () => (calls.push('speak'), Promise.resolve()),
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => (calls.push('hangup'), Promise.resolve()),
          },
          startConversation: () => Promise.resolve(conversation),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          transferTarget: () => Promise.resolve(null),
          log: () => undefined,
          error: () => undefined,
        },
      );
      session.onAnswered();
      await jest.runOnlyPendingTimersAsync();
      session.onSpeakEnded();
      session.onTranscript('Nick', true);
      await jest.advanceTimersByTimeAsync(10);
      const speaks = calls.filter((c) => c === 'speak').length;
      // Mientras suena la despedida pide algo más: no se contesta ni se corta.
      session.onTranscript('wait can I add a coke', false);
      session.onTranscript('Wait, can I add a Coke?', true);
      await jest.advanceTimersByTimeAsync(10);
      expect(calls).not.toContain('hangup');
      // Terminan las frases de la despedida: cuelga ya (sin los 2 s de espera).
      for (let i = 0; i < 3; i++) session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(10);
      expect(calls).toContain('hangup');
      expect(calls.filter((c) => c === 'speak').length).toBe(speaks);
    } finally {
      jest.useRealTimers();
    }
  });

  it('tras despedirse, un "Thanks, cool" del cliente no reabre la llamada: cuelga igual', async () => {
    jest.useFakeTimers();
    try {
      const calls: string[] = [];
      const session = new CallSession(
        { callControlId: 'v3:x', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: () => (calls.push('speak'), Promise.resolve()),
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => (calls.push('hangup'), Promise.resolve()),
          },
          startConversation: () =>
            Promise.resolve({
              language: 'en' as const,
              reply: (_t: string, h: ReplyHandlers) => {
                h.onToken('Thank you, Nick! Have a great day!');
                return Promise.resolve({
                  spoken: 'Thank you, Nick! Have a great day!',
                  endCall: true,
                  transfer: false,
                });
              },
            }),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          transferTarget: () => Promise.resolve(null),
          log: () => undefined,
          error: () => undefined,
        },
      );
      session.onAnswered();
      await jest.runOnlyPendingTimersAsync();
      session.onSpeakEnded();
      session.onTranscript('yes', true);
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded(); // las dos frases de la despedida
      session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(1_000);
      session.onTranscript('That was cool. Fine.', true);
      const speaks = calls.filter((c) => c === 'speak').length;
      await jest.advanceTimersByTimeAsync(2_100);
      expect(calls).toContain('hangup');
      // No contestó otra vez ("Glad to hear it!").
      expect(calls.filter((c) => c === 'speak').length).toBe(speaks);
    } finally {
      jest.useRealTimers();
    }
  });

  it('tras despedirse, una plática de fondo (solo parciales) no deja la línea abierta: cuelga a los ~8 s', async () => {
    jest.useFakeTimers();
    try {
      const calls: string[] = [];
      const session = new CallSession(
        { callControlId: 'v3:x', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: () => (calls.push('speak'), Promise.resolve()),
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => (calls.push('hangup'), Promise.resolve()),
          },
          startConversation: () =>
            Promise.resolve({
              language: 'en' as const,
              reply: (_t: string, h: ReplyHandlers) => {
                h.onToken('Thank you, Nick! Have a great day!');
                return Promise.resolve({
                  spoken: 'Thank you, Nick! Have a great day!',
                  endCall: true,
                  transfer: false,
                });
              },
            }),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          transferTarget: () => Promise.resolve(null),
          log: () => undefined,
          error: () => undefined,
        },
      );
      session.onAnswered();
      await jest.runOnlyPendingTimersAsync();
      session.onSpeakEnded();
      session.onTranscript('yes', true);
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded(); // las dos frases de la despedida
      session.onSpeakEnded();
      // Alguien sigue hablando cerca del teléfono: un parcial cada segundo, sin frase final.
      for (let i = 0; i < 12 && !calls.includes('hangup'); i++) {
        session.onTranscript('so the order was like', false);
        await jest.advanceTimersByTimeAsync(1_000);
      }
      expect(calls).toContain('hangup');
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    [4_000, ['Hi', 'Writing that down.', 'Anything else?']],
    [500, ['Hi', 'Perfect, anything else?']],
  ])(
    'si guardar el pedido tarda %i ms, dice "Still working on it." a los 2 s solo cuando tarda',
    async (modelMs, expected) => {
      jest.useFakeTimers();
      try {
        const said: string[] = [];
        const session = new CallSession(
          { callControlId: 'v3:x', from: '+1', to: '+2' },
          {
            commands: {
              answer: () => Promise.resolve(),
              speak: (_id, text) => (said.push(text), Promise.resolve()),
              startTranscription: () => Promise.resolve(),
              stopTranscription: () => Promise.resolve(),
              transfer: () => Promise.resolve(),
              hangup: () => Promise.resolve(),
            },
            startConversation: () =>
              Promise.resolve({
                language: 'en' as const,
                reply: async (_t: string, h: ReplyHandlers) => {
                  h.onTool?.('confirm_order');
                  await new Promise((r) => setTimeout(r, modelMs));
                  h.onToken('Perfect, anything else?');
                  h.onFlush?.();
                  return {
                    spoken: 'Perfect, anything else?',
                    endCall: false,
                    transfer: false,
                  };
                },
              }),
            greeting: 'Hi',
            voice: {
              en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
              es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
            },
            stt: { engine: 'Deepgram', model: 'nova-3' },
            transferTarget: () => Promise.resolve(null),
            thinkingAckMs: 2_000,
            log: () => undefined,
            error: () => undefined,
          },
        );
        session.onAnswered();
        await jest.advanceTimersByTimeAsync(10);
        session.onSpeakEnded();
        session.onTranscript('a spider roll and a steak combo', true);
        await jest.advanceTimersByTimeAsync(modelMs + 4_000);
        session.onSpeakEnded();
        session.onSpeakEnded();
        expect(said).toEqual(expected);
        session.dispose();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('"Still working on it." no se corta: un "okay" se ignora y lo demás se junta y se vuelve a pensar (una sola respuesta)', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const asked: string[] = [];
      const session = new CallSession(
        { callControlId: 'v3:x', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: (_id, text) => (said.push(text), Promise.resolve()),
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => Promise.resolve(),
          },
          startConversation: () =>
            Promise.resolve({
              language: 'en' as const,
              reply: async (t: string, h: ReplyHandlers) => {
                asked.push(t);
                const slow = asked.length === 1;
                if (slow) h.onTool?.('confirm_order');
                await new Promise((r) => setTimeout(r, slow ? 5_000 : 100));
                const out = slow ? 'Perfect, anything else?' : 'Sure, added.';
                h.onToken(out);
                h.onFlush?.();
                return { spoken: out, endCall: false, transfer: false };
              },
            }),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          transferTarget: () => Promise.resolve(null),
          thinkingAckMs: 3_000,
          log: () => undefined,
          error: () => undefined,
        },
      );
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('a spider roll and a steak combo', true);
      await jest.advanceTimersByTimeAsync(3_100); // sonó "Still working on it."
      session.onTranscript('okay so', false);
      session.onTranscript('Okay.', true);
      session.onTranscript('and a coke please', true);
      await jest.advanceTimersByTimeAsync(2_500); // sale la respuesta lenta, sin cortarse
      session.onSpeakEnded();
      session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(3_000);
      expect(said).toEqual(['Hi', 'Writing that down.', 'Sure, added.']);
      expect(asked).toHaveLength(2);
      expect(asked[1]).toContain('and a coke please');
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('ya dijo que sí al nombre y agrega "It is.": no se vuelve a pensar, se guarda el pedido (Nancy, Hoover 18 dic)', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const asked: string[] = [];
      const session = new CallSession(
        { callControlId: 'v3:x', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: (_id, text) => (said.push(text), Promise.resolve()),
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => Promise.resolve(),
          },
          startConversation: () =>
            Promise.resolve({
              language: 'en' as const,
              reply: async (t: string, h: ReplyHandlers) => {
                asked.push(t);
                const first = asked.length === 1;
                if (!first) h.onTool?.('confirm_order');
                await new Promise((r) => setTimeout(r, first ? 100 : 5_000));
                const out = first
                  ? 'Is this under Nancy?'
                  : 'Thank you, Nancy! Your order number is 109.';
                h.onToken(out);
                h.onFlush?.();
                return { spoken: out, endCall: false, transfer: false };
              },
            }),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          transferTarget: () => Promise.resolve(null),
          thinkingAckMs: 3_000,
          log: () => undefined,
          error: () => undefined,
        },
      );
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript("That's it.", true);
      await jest.advanceTimersByTimeAsync(3_000);
      session.onSpeakEnded();
      session.onTranscript('Yes.', true);
      await jest.advanceTimersByTimeAsync(3_100); // suena la frase de relleno
      session.onTranscript('It is.', true);
      session.onTranscript('Okay.', true);
      await jest.advanceTimersByTimeAsync(3_000);
      session.onSpeakEnded();
      session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(3_000);
      expect(asked).toHaveLength(2);
      expect(said.slice(-2)).toEqual([
        'Thank you, Nancy!',
        'Your order number is 109.',
      ]);
      expect(said.filter((x) => x === 'Is this under Nancy?')).toHaveLength(1);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('isReaffirm: solo reafirmar el sí, sin nada nuevo', () => {
    for (const t of [
      'It is.',
      'Yep.',
      "Yes, that's right.",
      'Okay.',
      "Yes ma'am.",
    ])
      expect(isReaffirm(t)).toBe(true);
    for (const t of [
      'Actually, put it under Mike.',
      'No.',
      'It is Nancy Smith.',
    ])
      expect(isReaffirm(t)).toBe(false);
  });

  const mkSession = (
    said: string[],
    asked: string[],
    reply: (
      t: string,
      h: ReplyHandlers,
      signal?: AbortSignal,
    ) => Promise<{ spoken: string; endCall: boolean; transfer: boolean }>,
    classify?: (t: string) => Promise<TurnKind>,
  ) =>
    new CallSession(
      { callControlId: 'v3:y', from: '+1', to: '+2' },
      {
        commands: {
          answer: () => Promise.resolve(),
          speak: (_id, text) => (said.push(text), Promise.resolve()),
          startTranscription: () => Promise.resolve(),
          stopTranscription: () => Promise.resolve(),
          transfer: () => Promise.resolve(),
          hangup: () => Promise.resolve(),
        },
        startConversation: () =>
          Promise.resolve({
            language: 'en' as const,
            reply: async (t: string, h: ReplyHandlers, sig?: AbortSignal) => (
              asked.push(t),
              reply(t, h, sig)
            ),
            ...(classify ? { classifyTurn: (t: string) => classify(t) } : {}),
          }),
        greeting: 'Hi',
        voice: {
          en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
          es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
        },
        stt: { engine: 'Deepgram', model: 'nova-3' },
        transferTarget: () => Promise.resolve(null),
        thinkingAckMs: 3_000,
        log: (m: string) => (process.env.DBG ? console.log(m) : undefined),
        error: () => undefined,
      },
    );

  it('sin guardar pedido no dice "Still working on it." aunque el modelo tarde', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const session = mkSession(said, [], async (_t, h) => {
        await new Promise((r) => setTimeout(r, 6_000));
        h.onToken('Perfect, anything else?');
        return {
          spoken: 'Perfect, anything else?',
          endCall: false,
          transfer: false,
        };
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('a spider roll', true);
      await jest.advanceTimersByTimeAsync(7_000);
      expect(said).toEqual(['Hi', 'Perfect, anything else?']);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('al agregar productos, si el aviso de la herramienta llega tarde, dice "Still working on it." en ese momento', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const session = mkSession(said, [], async (_t, h) => {
        await new Promise((r) => setTimeout(r, 5_000));
        h.onTool?.('set_order_item');
        await new Promise((r) => setTimeout(r, 1_000));
        h.onToken('Perfect, anything else?');
        h.onFlush?.();
        return {
          spoken: 'Perfect, anything else?',
          endCall: false,
          transfer: false,
        };
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('two chicken hibachi and a steak hibachi', true);
      await jest.advanceTimersByTimeAsync(5_500);
      expect(said).toEqual(['Hi', 'Writing that down.']);
      session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(2_000);
      expect(said).toEqual(['Hi', 'Writing that down.', 'Anything else?']);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('si la respuesta llega junto con la herramienta, no dice "Still working on it."', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const session = mkSession(said, [], async (_t, h) => {
        await new Promise((r) => setTimeout(r, 3_500));
        h.onToken('Perfect, anything else?');
        h.onTool?.('set_order_item');
        h.onFlush?.();
        return {
          spoken: 'Perfect, anything else?',
          endCall: false,
          transfer: false,
        };
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('two chicken hibachi and three cokes', true);
      await jest.advanceTimersByTimeAsync(6_000);
      expect(said).toEqual(['Hi', 'Perfect, anything else?']);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['order', ['Hi', 'Writing that down.', 'Anything else?']],
    ['change', ['Hi', 'Got it, let me fix that for you.', 'Anything else?']],
    ['none', ['Hi', 'Perfect, anything else?']],
    ['done', ['Hi', 'Alright, just a second.', 'Anything else?']],
  ] as const)(
    'clasificador "%s": la frase sale a tiempo aunque la herramienta llegue al final con la respuesta',
    async (kind, expected) => {
      jest.useFakeTimers();
      try {
        const said: string[] = [];
        const session = mkSession(
          said,
          [],
          async (_t, h) => {
            await new Promise((r) => setTimeout(r, 5_000));
            h.onToken('Perfect, anything else?');
            h.onTool?.('set_order_item');
            h.onFlush?.();
            return {
              spoken: 'Perfect, anything else?',
              endCall: false,
              transfer: false,
            };
          },
          () => new Promise((r) => setTimeout(() => r(kind), 400)),
        );
        session.onAnswered();
        await jest.advanceTimersByTimeAsync(10);
        session.onSpeakEnded();
        session.onTranscript('two shrimp hibachi and three diet cokes', true);
        await jest.advanceTimersByTimeAsync(4_000);
        session.onSpeakEnded();
        await jest.advanceTimersByTimeAsync(3_000);
        expect(said).toEqual(expected);
        session.dispose();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('"Are you still there?" mientras trabaja: "Yes, I\'m still here!…" sin cortar la respuesta', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const asked: string[] = [];
      const session = mkSession(said, asked, async (_t, h) => {
        await new Promise((r) => setTimeout(r, 8_000));
        h.onToken('Perfect, anything else?');
        h.onFlush?.();
        return {
          spoken: 'Perfect, anything else?',
          endCall: false,
          transfer: false,
        };
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('two steak hibachi and a scallops bento', true);
      await jest.advanceTimersByTimeAsync(4_500);
      session.onTranscript('Are you still there?', true);
      await jest.advanceTimersByTimeAsync(100);
      session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(5_000);
      expect(said).toEqual([
        'Hi',
        // Sin pedido guardado ni clasificador que diga que es un pedido: la frase corta.
        "Yes, I'm here! One second.",
        'Perfect, anything else?',
      ]);
      expect(asked).toEqual(['two steak hibachi and a scallops bento']);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('"Hello?" sin pedido mientras trabaja: "Yes, I\'m here! One second." y no se corta aunque llegue la respuesta (Hoover 11:02, 23 dic.)', async () => {
    jest.useFakeTimers();
    try {
      const sent: { text: string; stop?: string }[] = [];
      const session = new CallSession(
        { callControlId: 'v3:h', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: (_id, text, o) => (
              sent.push({ text, stop: o?.stop }),
              Promise.resolve()
            ),
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => Promise.resolve(),
          },
          startConversation: () =>
            Promise.resolve({
              language: 'en' as const,
              hasItems: false,
              classifyTurn: () => Promise.resolve('none' as TurnKind),
              reply: async (_t: string, h: ReplyHandlers) => {
                await new Promise((r) => setTimeout(r, 3_900));
                h.onToken(
                  "Sorry, I didn't quite catch that. Could you say it again?",
                );
                h.onFlush?.();
                return {
                  spoken:
                    "Sorry, I didn't quite catch that. Could you say it again?",
                  endCall: false,
                  transfer: false,
                };
              },
            }),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          transferTarget: () => Promise.resolve(null),
          thinkingAckMs: 3_000,
          log: () => undefined,
          error: () => undefined,
        },
      );
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript("I'm sorry. Can ask what you're looking?", true);
      await jest.advanceTimersByTimeAsync(3_000);
      session.onTranscript('Hello?', true);
      // La respuesta llega enseguida, antes de que empiece a sonar la frase fija.
      await jest.advanceTimersByTimeAsync(1_500);
      session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(3_000);
      const texts = sent.map((x) => x.text);
      expect(texts).toContain("Yes, I'm here! One second.");
      expect(texts.join(' ')).not.toMatch(/getting that ready/);
      const reply = sent.find((x) => x.text.startsWith('Sorry, I didn'));
      expect(reply).toBeDefined();
      // No corta la frase fija: la respuesta se encola detrás.
      expect(reply?.stop).toBeUndefined();
      expect(texts.indexOf("Yes, I'm here! One second.")).toBeLessThan(
        texts.indexOf(reply!.text),
      );
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('si la IA sigue sin contestar, las frases de relleno cambian cada pocos segundos', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const session = mkSession(
        said,
        [],
        async (_t, h) => {
          await new Promise((r) => setTimeout(r, 13_000));
          h.onToken('Perfect, anything else?');
          h.onFlush?.();
          return {
            spoken: 'Perfect, anything else?',
            endCall: false,
            transfer: false,
          };
        },
        () => Promise.resolve('order'),
      );
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('two steak hibachi and a scallops bento', true);
      for (let i = 0; i < 28; i++) {
        await jest.advanceTimersByTimeAsync(500);
        session.onSpeakEnded();
      }
      expect(said).toEqual([
        'Hi',
        'Writing that down.',
        "I'm still on it, one moment please.",
        'Almost there, thanks for your patience.',
        'Just a few more seconds.',
        'Thanks for waiting, nearly done.',
        'Anything else?',
      ]);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('un "okay" solo después de "Anything else?" no se contesta', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const asked: string[] = [];
      const session = mkSession(said, asked, (_t, h) => {
        h.onToken('Perfect, anything else?');
        h.onFlush?.();
        return Promise.resolve({
          spoken: 'Perfect, anything else?',
          endCall: false,
          transfer: false,
        });
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('a spider roll', true);
      await jest.advanceTimersByTimeAsync(500);
      session.onSpeakEnded();
      session.onTranscript('Okay.', true);
      await jest.advanceTimersByTimeAsync(1_000);
      expect(asked).toEqual(['a spider roll']);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('la frase de relleno no suena mientras el cliente sigue hablando; sale cuando se calla', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const session = mkSession(
        said,
        [],
        async (_t, h) => {
          await new Promise((r) => setTimeout(r, 6_000));
          h.onToken('Perfect, anything else?');
          h.onFlush?.();
          return {
            spoken: 'Perfect, anything else?',
            endCall: false,
            transfer: false,
          };
        },
        () => Promise.resolve('order'),
      );
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('four sprites', true);
      // sigue hablando (parciales) hasta los 3.5 s
      for (let i = 0; i < 7; i++) {
        await jest.advanceTimersByTimeAsync(500);
        session.onTranscript('the lemon lime', false);
      }
      expect(said).toEqual(['Hi']);
      // parcial tomado como final a los 2 s → se vuelve a pensar; la frase sale 3 s después (ackMs del helper)
      await jest.advanceTimersByTimeAsync(6_000);
      expect(said).toEqual(['Hi', 'Writing that down.']);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('la primera frase rota entre turnos del mismo tipo', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const session = mkSession(
        said,
        [],
        async (_t, h) => {
          await new Promise((r) => setTimeout(r, 4_000));
          h.onToken('Anything else?');
          h.onFlush?.();
          return { spoken: 'Anything else?', endCall: false, transfer: false };
        },
        () => Promise.resolve('order'),
      );
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      for (const dish of ['a spider roll', 'two crab rangoons']) {
        session.onTranscript(dish, true);
        for (let i = 0; i < 12; i++) {
          await jest.advanceTimersByTimeAsync(500);
          session.onSpeakEnded();
        }
      }
      expect(
        said.filter(
          (t) =>
            t !== 'Anything else?' && t !== 'Would you like anything else?',
        ),
      ).toEqual(['Hi', 'Writing that down.', 'Got it, adding that now.']);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('modo escucha: si el cliente habla en pedazos encima, junta todo y contesta una sola vez', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const asked: string[] = [];
      const session = mkSession(said, asked, async (_t, h, sig) => {
        await new Promise((r, j) => {
          setTimeout(r, 3_000);
          sig?.addEventListener('abort', () => j(new Error('abort')));
        });
        h.onToken('Got it, anything else?');
        h.onFlush?.();
        return {
          spoken: 'Got it, anything else?',
          endCall: false,
          transfer: false,
        };
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('two steak hibachi', true);
      await jest.advanceTimersByTimeAsync(500);
      session.onTranscript('no wait one steak', true);
      await jest.advanceTimersByTimeAsync(500);
      session.onTranscript('and one chicken hibachi', true);
      await jest.advanceTimersByTimeAsync(100);
      expect(said).toContain('Okay, one moment.');
      await jest.advanceTimersByTimeAsync(6_000);
      session.onSpeakEnded();
      session.onSpeakEnded();
      expect(said.filter((x) => x === 'Got it, anything else?')).toHaveLength(
        1,
      );
      expect(asked.at(-1)).toContain('and one chicken hibachi');
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('frase a medias ("like maybe"): no contesta ni suena relleno hasta que termina de pedir', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const asked: string[] = [];
      const session = mkSession(
        said,
        asked,
        async (_t, h) => {
          await new Promise((r) => setTimeout(r, 2_500));
          h.onToken('Perfect, anything else?');
          h.onFlush?.();
          return {
            spoken: 'Perfect, anything else?',
            endCall: false,
            transfer: false,
          };
        },
        () => Promise.resolve('order'),
      );
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('Can I get a steak bowl? Like maybe', true);
      await jest.advanceTimersByTimeAsync(3_500); // pausa larga pensando
      expect(asked).toEqual([]);
      expect(said).toEqual(['Hi']);
      session.onTranscript('a chicken bowl too', true);
      await jest.advanceTimersByTimeAsync(7_000);
      expect(asked).toEqual([
        'Can I get a steak bowl? Like maybe a chicken bowl too',
      ]);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('si iba a repetir "Anything else?" tal cual, lo dice con otras palabras (nunca se queda callada)', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const session = mkSession(said, [], (_t, h) => {
        h.onToken('Anything else?');
        h.onFlush?.();
        return Promise.resolve({
          spoken: 'Anything else?',
          endCall: false,
          transfer: false,
        });
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript('a spider roll', true);
      await jest.advanceTimersByTimeAsync(500);
      session.onSpeakEnded();
      session.onTranscript('blue zero', true);
      await jest.advanceTimersByTimeAsync(1_500);
      expect(said).toEqual([
        'Hi',
        'Anything else?',
        'Would you like anything else?',
      ]);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('la lectura del pedido no se corta: lo que dice el cliente se atiende al terminar', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const asked: string[] = [];
      const session = mkSession(said, asked, (t, h) => {
        if (asked.length === 1) {
          const out =
            "Okay, let's confirm your order: one spider roll. Your total is twelve dollars before tax. Does that sound right?";
          h.onToken(out);
          h.onFlush?.();
          return Promise.resolve({
            spoken: out,
            endCall: false,
            transfer: false,
          });
        }
        h.onToken(
          t.includes('two')
            ? 'Got it, two spider rolls.'
            : 'Great! Can I get a name for the order?',
        );
        h.onFlush?.();
        return Promise.resolve({
          spoken: 'x',
          endCall: false,
          transfer: false,
        });
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript("that's all", true);
      await jest.advanceTimersByTimeAsync(1_500);
      const readback = said.length;
      expect(said.slice(1).join(' ')).toContain("let's confirm your order");
      // a media lectura: parcial y frases del cliente no la cortan
      session.onTranscript('wait I want', false);
      session.onTranscript('Okay.', true);
      session.onTranscript('wait I want two of them', true);
      await jest.advanceTimersByTimeAsync(3_000);
      expect(said.length).toBe(readback);
      expect(asked).toEqual(["that's all"]);
      // termina de sonar la lectura (todas sus frases)
      for (let i = 1; i < readback; i++) session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(3_000);
      expect(asked).toEqual(["that's all", 'wait I want two of them']);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('si el cliente dicta de corrido, a los 18 s sin audio nuestro dice "Mm-hm." (que no se corte la llamada)', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const logs: string[] = [];
      const session = new CallSession(
        { callControlId: 'v3:x', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: (_id, text) => (said.push(text), Promise.resolve()),
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => Promise.resolve(),
          },
          startConversation: () =>
            Promise.resolve({
              language: 'en' as const,
              reply: () =>
                Promise.resolve({
                  spoken: '',
                  endCall: false,
                  transfer: false,
                }),
            }),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          transferTarget: () => Promise.resolve(null),
          log: (m) => logs.push(m),
          error: () => undefined,
        },
      );
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded(); // terminó el saludo
      // Dicta sin parar: solo parciales que se van alargando (nunca una pausa).
      const words =
        'one shrimp bowl one chicken dinner one salmon and one california roll'.split(
          ' ',
        );
      for (let i = 1; i <= words.length; i++) {
        session.onTranscript(words.slice(0, i).join(' '), false);
        await jest.advanceTimersByTimeAsync(1_600);
      }
      await jest.advanceTimersByTimeAsync(1_500); // ~20 s sin audio nuestro, sigue hablando
      expect(said).toEqual(['Hi', 'Mm-hm.']);
      expect(
        logs.some((l) => l.includes('para que no se corte la llamada')),
      ).toBe(true);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('nadie habla y la IA no dice nada: a los 22 s también manda un "Mm-hm." de seguridad', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      const session = new CallSession(
        { callControlId: 'v3:x', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: (_id, text) => (said.push(text), Promise.resolve()),
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => Promise.resolve(),
          },
          startConversation: () =>
            Promise.resolve({
              language: 'en' as const,
              reply: () =>
                Promise.resolve({
                  spoken: '',
                  endCall: false,
                  transfer: false,
                }),
            }),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          transferTarget: () => Promise.resolve(null),
          log: () => undefined,
          error: () => undefined,
        },
      );
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      await jest.advanceTimersByTimeAsync(KEEPALIVE_IDLE_MS - 2_000);
      expect(said).toEqual(['Hi']);
      await jest.advanceTimersByTimeAsync(3_000);
      expect(said).toEqual(['Hi', 'Mm-hm.']);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('línea muda con platillos: pregunta dos veces, se despide y cuelga antes del minuto (el "Mm-hm." no lo impide)', async () => {
    jest.useFakeTimers();
    try {
      const said: string[] = [];
      let hungUpAt = 0;
      const start = Date.now();
      const ref: { session?: CallSession } = {};
      const session = new CallSession(
        { callControlId: 'v3:x', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: (_id, text) => {
              said.push(text);
              setTimeout(() => ref.session?.onSpeakEnded(), 500); // Telnyx: terminó de sonar
              return Promise.resolve();
            },
            startTranscription: () => Promise.resolve(),
            stopTranscription: () => Promise.resolve(),
            transfer: () => Promise.resolve(),
            hangup: () => {
              hungUpAt = Date.now();
              setTimeout(() => ref.session?.dispose(), 100); // Telnyx: call.hangup
              return Promise.resolve();
            },
          },
          startConversation: () =>
            Promise.resolve({
              language: 'en' as const,
              hasItems: true,
              reply: (_t: string, h: ReplyHandlers) => {
                h.onToken('Are you still there?');
                return Promise.resolve({
                  spoken: 'Are you still there?',
                  endCall: false,
                  transfer: false,
                });
              },
            }),
          greeting: 'Hi',
          voice: {
            en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
            es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
          },
          stt: { engine: 'Deepgram', model: 'nova-3' },
          silenceMs: 3_800,
          hangupGraceMs: 0,
          transferTarget: () => Promise.resolve(null),
          log: () => undefined,
          error: () => undefined,
        },
      );
      ref.session = session;
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(70_000);
      expect(hungUpAt).toBeGreaterThan(0);
      expect(hungUpAt - start).toBeLessThan(60_000);
      expect(said.filter((x) => x === 'Are you still there?')).toHaveLength(2);
      expect(said).not.toContain('Mm-hm.');
    } finally {
      jest.useRealTimers();
    }
  });

  it('volvió a marcar tras una llamada sin pedido: dice la frase y pasa con el gerente', async () => {
    const { session, spoken, names } = setup(
      [],
      '+12055550100',
      0,
      0,
      0,
      undefined,
      true,
    );
    session.onAnswered();
    await session.idle();
    await new Promise((r) => setTimeout(r, 2_100 + 70 * 75));
    await session.idle();
    expect(spoken()).toEqual([
      'Transferring you to the manager, thank you for calling back.',
    ]);
    expect(names()).toContain('transfer');
    expect(names()).not.toContain('startTranscription');
  }, 15_000);

  it('sin gerente disponible, contesta la IA como siempre', async () => {
    const { session, spoken, names } = setup(
      [],
      null,
      0,
      0,
      0,
      undefined,
      true,
    );
    session.onAnswered();
    await session.idle();
    expect(spoken()).toEqual(['Otoro, what can I get you?']);
    expect(names()).not.toContain('transfer');
  });
});

describe('isHello / lastQuestionOf', () => {
  it('reconoce solo los "¿hay alguien?"', () => {
    for (const t of [
      'Hello?',
      'Hello? Hello?',
      'Yes. Can you hear me?',
      "Who's this? Hello?",
      'Are you there?',
      '¿Bueno?',
      'hello, are you still there',
    ])
      expect(isHello(t)).toBe(true);
    for (const t of [
      'Hello, can I get a steak bowl?',
      'Hi, I want to place an order',
      'Yes.',
      'Hibachi chicken',
      'Hey can I get two rolls',
      '',
    ])
      expect(isHello(t)).toBe(false);
  });
  it('toma la última pregunta de lo dicho', () => {
    expect(
      lastQuestionOf(
        'Your total is ten dollars before tax. Does that sound right?',
      ),
    ).toBe('Does that sound right?');
    expect(lastQuestionOf('Perfect, anything else?')).toBe(
      'Perfect, anything else?',
    );
    expect(lastQuestionOf('Got it.')).toBeUndefined();
  });
});

describe('CallSession: "Hello?" del cliente', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const start = async (script: Step[]) => {
    const t = setup(script);
    t.session.onAnswered();
    await t.session.idle();
    t.session.onSpeakEnded(); // terminó el saludo
    return t;
  };

  it('justo después del saludo: "Hi! What can I get started for you?" sin llamar al modelo', async () => {
    const t = await start([]);
    await wait(HELLO_GRACE_MS + 50);
    t.session.onTranscript('Hello?', true);
    await wait(HELLO_WAIT_MS + 50);
    await t.session.idle();
    expect(t.spoken().at(-1)).toBe('Hi! What can I get started for you?');
    expect(t.received).toEqual([]);
  });

  it('"Hi." y sigue pidiendo: no contesta el saludo, le deja pedir', async () => {
    const t = await start([{ tokens: ['Perfect, anything else?'] }]);
    await wait(HELLO_GRACE_MS + 50);
    t.session.onTranscript('Hi.', true);
    await wait(300);
    t.session.onTranscript('Can I get one steak', false);
    t.session.onTranscript('Can I get one steak hibachi, medium well?', true);
    await wait(HELLO_WAIT_MS + 50);
    await t.session.idle();
    expect(t.spoken()).not.toContain('Hi! What can I get started for you?');
    expect(t.received).toEqual(['Can I get one steak hibachi, medium well?']);
  });

  it('tras un silencio: "Yes, I\'m here!" + la última pregunta, sin llamar al modelo', async () => {
    const t = await start([{ tokens: ['Perfect, anything else?'] }]);
    t.session.onTranscript('one steak bowl', true);
    await t.session.idle();
    t.session.onSpeakEnded();
    await wait(HELLO_GRACE_MS + 50);
    t.session.onTranscript('Hello?', true);
    await wait(HELLO_WAIT_MS + 50);
    await t.session.idle();
    expect(t.spoken().at(-1)).toBe("Yes, I'm here! Perfect, anything else?");
    expect(t.received).toEqual(['one steak bowl']);
  });

  it('no repite si el "Hello?" se cruzó con nuestra voz', async () => {
    const t = await start([{ tokens: ['Perfect, anything else?'] }]);
    t.session.onTranscript('one steak bowl', true);
    await t.session.idle();
    const before = t.spoken().length;
    t.session.onTranscript('Hello?', true); // todavía está sonando
    await t.session.idle();
    t.session.onSpeakEnded();
    t.session.onTranscript('Hello?', true); // acaba de terminar de sonar
    await t.session.idle();
    expect(t.spoken().length).toBe(before);
    expect(t.received).toEqual(['one steak bowl']);
  });

  it('"Hello? Hello?" seguido se contesta una sola vez', async () => {
    const t = await start([]);
    await wait(HELLO_GRACE_MS + 50);
    t.session.onTranscript('Hello?', true);
    await t.session.idle();
    t.session.onSpeakEnded();
    await wait(HELLO_GRACE_MS + 50);
    t.session.onTranscript('Hello?', true);
    await t.session.idle();
    expect(
      t.spoken().filter((x) => x === 'Hi! What can I get started for you?'),
    ).toHaveLength(1);
  });

  it('un "Hello?" parcial no cancela la respuesta que ya viene', async () => {
    let release!: () => void;
    const t = await start([]);
    t.conversation.reply = (text, handlers) => {
      t.received.push(text);
      return new Promise((resolve) => {
        release = () => {
          handlers.onToken('Perfect, anything else?');
          resolve({
            spoken: 'Perfect, anything else?',
            endCall: false,
            transfer: false,
          });
        };
      });
    };
    t.session.onTranscript('one steak bowl', true);
    await wait(10);
    t.session.onTranscript('Hello', false);
    t.session.onTranscript('Hello?', true);
    release();
    await t.session.idle();
    expect(t.spoken().at(-1)).toBe('Perfect, anything else?');
    expect(t.received).toEqual(['one steak bowl']);
  });

  it('"Hello, can I get a steak bowl" va a la IA como siempre', async () => {
    const t = await start([{ tokens: ['Perfect, anything else?'] }]);
    t.session.onTranscript('Hello, can I get a steak bowl', true);
    await t.session.idle();
    expect(t.received).toEqual(['Hello, can I get a steak bowl']);
  });
});

describe('ASKS_NAME (frase de relleno al dar el nombre, pedido 23 de Homewood)', () => {
  it('reconoce cualquier forma de preguntar el nombre', () => {
    for (const q of [
      'Is this order under Taek?',
      'Is this under Nick?',
      'Can I get a name for the order?',
      'What name should I put on the order?',
      'Great! Is this under Russell?',
    ])
      expect(ASKS_NAME.test(q)).toBe(true);
  });
  it('no confunde otras preguntas', () => {
    for (const q of [
      'Perfect, anything else?',
      'Your total is eighteen dollars before tax. Does that sound right?',
      'How would you like the steak cooked?',
    ])
      expect(ASKS_NAME.test(q)).toBe(false);
  });
});
