import { readFileSync } from 'fs';
import { join } from 'path';
import type {
  CallLanguage,
  ReplyHandlers,
  ReplyResult,
} from '../ai/conversation';
import type { CallCommands } from '../telnyx/call-commands';
import {
  labelTurn,
  NOISE_WARNING,
  NoiseDetector,
  RESUME_EMPTY,
  RESUME_OPTIONS,
  RESUME_RESTART,
} from './background-noise';
import { CallSession, type ConversationLike } from './call-session';
import { MUST_NOT_TRIGGER, MUST_TRIGGER } from './background-noise.cases';

function triggers(turns: string[], lastAi = ''): boolean {
  const d = new NoiseDetector();
  return turns.some((t) => d.observe(t, labelTurn(t, lastAi)));
}

describe('Ruido de fondo: etiquetas y detector (capa 1)', () => {
  it.each(MUST_TRIGGER)('dispara: $id', ({ turns }) => {
    expect(triggers(turns)).toBe(true);
  });

  it.each(MUST_NOT_TRIGGER)('no dispara: $id', ({ turns, lastAi }) => {
    expect(triggers(turns, lastAi)).toBe(false);
  });

  it('"inside" no cuenta como "side"; un "yes" suelto no reinicia; un pedido sí', () => {
    expect(labelTurn('I was inside the house the whole time today.')).toBe(
      'ajena',
    );
    const d = new NoiseDetector();
    const a = "I've never seen anything like that in my life.";
    expect(d.observe(a, labelTurn(a))).toBe(false);
    expect(d.observe('Yeah.', labelTurn('Yeah.'))).toBe(false);
    const o = 'Can I get a chicken bowl?';
    expect(d.observe(o, labelTurn(o))).toBe(false);
    expect(d.observe(a, labelTurn(a))).toBe(false); // el pedido reinició: va 1
    expect(d.observe(a, labelTurn(a))).toBe(true);
  });

  it('regresión: 0 disparos en llamadas reales que terminaron en pedido', () => {
    const calls = JSON.parse(
      readFileSync(
        join(__dirname, 'fixtures/llamadas-con-pedido.json'),
        'utf8',
      ),
    ) as [string, string][][];
    expect(calls.length).toBeGreaterThan(300);
    const hits = calls.filter((turns) => {
      const d = new NoiseDetector();
      return turns.some(([ai, said]) => d.observe(said, labelTurn(said, ai)));
    });
    expect(hits.map((t) => t.map(([, s]) => s).join(' | '))).toEqual([]);
  });
});

// ---------- En la llamada ----------

interface Harness {
  session: CallSession;
  spoken: () => string[];
  received: string[];
  notes: string[];
  state: { items: number; step: 'ordering' | 'readback' | 'name' | 'done' };
}

function harness(language: CallLanguage = 'en', items = 0): Harness {
  const calls: [string, ...unknown[]][] = [];
  const commands: CallCommands = {
    answer: () => Promise.resolve(),
    speak: (...args) => (calls.push(['speak', ...args]), Promise.resolve()),
    startTranscription: () => Promise.resolve(),
    stopTranscription: () => Promise.resolve(),
    transfer: () => Promise.resolve(),
    hangup: () => Promise.resolve(),
  };
  const received: string[] = [];
  const notes: string[] = [];
  const state = { items, step: 'ordering' as Harness['state']['step'] };
  const conversation: ConversationLike = {
    language,
    get hasItems() {
      return state.items > 0;
    },
    get itemCount() {
      return state.items;
    },
    get closingStep() {
      return state.step;
    },
    menuNames: ['Hibachi Chicken', 'Shrimp Hibachi', 'Steak Bowl'],
    clearOrder: () => {
      notes.push('[clearOrder]');
      state.items = 0;
    },
    noteSystem: (n: string) => notes.push(n),
    noteAside: (c: string, s: string) => notes.push(`[aside] ${c} → ${s}`),
    reply(text: string, h: ReplyHandlers): Promise<ReplyResult> {
      received.push(text);
      if (language === 'es') h.onLanguage('es');
      const line = 'Perfect, anything else?';
      h.onToken(line);
      return Promise.resolve({ spoken: line, endCall: false, transfer: false });
    },
  };
  const v = (l: string) => ({
    sttLanguage: l,
    ttsLanguage: `${l}-US`,
    ttsVoice: 'v',
  });
  const session = new CallSession(
    { callControlId: 'v3:ruido', from: '+12055551111', to: '+2' },
    {
      commands,
      startConversation: () => Promise.resolve(conversation),
      greeting: 'Otoro, what can I get you?',
      voice: { en: v('en'), es: v('es') },
      stt: { engine: 'Deepgram', model: 'nova-3' },
      silenceMs: 0,
      pauseMs: 0,
      replyDelayMs: 0,
      hangupGraceMs: 0,
      transferTarget: () => Promise.resolve(null),
      log: (m: string) => (process.env.DBG ? console.log(m) : undefined),
      error: () => undefined,
    },
  );
  const spoken = () =>
    calls.filter(([n]) => n === 'speak').map(([, , t]) => t as string);
  return { session, spoken, received, notes, state };
}

const tick = () => new Promise((r) => setTimeout(r, 30));
async function start(h: Harness) {
  h.session.onAnswered();
  await h.session.idle();
  h.session.onSpeakEnded();
}
async function say(h: Harness, text: string) {
  h.session.onTranscript(text, true);
  await tick();
  await h.session.idle();
  h.session.onSpeakEnded();
  await tick();
}

const TELE = [
  "That's that's the Kardashian today. Yeah. That's what I was talking about. That's his that's his attorney.",
  "The attorney. That's the Kardashian's desk. Everyone on my I see you then. I have It's in dryer. We're going upstairs.",
];

describe('Ruido de fondo en la llamada', () => {
  it('con 2 frases ajenas seguidas pide acercarse al teléfono, una sola vez por llamada', async () => {
    const h = harness();
    await start(h);
    await say(h, TELE[0]);
    await say(h, TELE[1]);
    expect(h.spoken().at(-1)).toBe(NOISE_WARNING.en);
    // La segunda frase no fue al modelo grande (la contestó la frase fija).
    expect(h.received).toEqual([TELE[0]]);
    // Sigue el ruido: no se repite el aviso.
    await say(h, TELE[0]);
    await say(h, TELE[1]);
    await say(h, TELE[0]);
    expect(h.spoken().filter((s) => s === NOISE_WARNING.en)).toHaveLength(1);
    h.session.dispose();
  });

  it('en español usa la frase en español', async () => {
    const h = harness('es');
    await start(h);
    await say(h, TELE[0]);
    await say(h, TELE[1]);
    expect(h.spoken().at(-1)).toBe(NOISE_WARNING.es);
    h.session.dispose();
  });

  it('no se dispara mientras se lee el pedido o se pide el nombre: se pospone', async () => {
    const h = harness('en', 2);
    h.state.step = 'readback';
    await start(h);
    await say(h, TELE[0]);
    await say(h, TELE[1]);
    expect(h.spoken()).not.toContain(NOISE_WARNING.en);
    // Ya no se está leyendo el pedido: la siguiente frase ajena trae el aviso pendiente.
    h.state.step = 'ordering';
    await say(h, TELE[0]);
    expect(h.spoken().at(-1)).toBe(NOISE_WARNING.en);
    h.session.dispose();
  });

  it('retomar con el pedido vacío: pregunta qué quiere pedir y no repite el aviso', async () => {
    const h = harness();
    await start(h);
    await say(h, TELE[0]);
    await say(h, TELE[1]);
    await say(h, 'Oh, my bad. Sorry. Okay, are you ready to take my order?');
    expect(h.spoken().at(-1)).toBe(RESUME_EMPTY.en);
    expect(h.spoken().filter((s) => s === NOISE_WARNING.en)).toHaveLength(1);
    h.session.dispose();
  });

  it('retomar con 2 platillos: ofrece las dos opciones', async () => {
    const h = harness('en', 2);
    await start(h);
    await say(h, TELE[0]);
    await say(h, TELE[1]);
    await say(h, 'Sorry, okay, are you ready?');
    expect(h.spoken().at(-1)).toBe(RESUME_OPTIONS.en);
    h.session.dispose();
  });

  async function offered(): Promise<Harness> {
    const h = harness('en', 2);
    await start(h);
    await say(h, TELE[0]);
    await say(h, TELE[1]);
    await say(h, 'Sorry, okay, are you ready?');
    return h;
  }

  it('escoge "read it back": el modelo recibe la regla de platillo por platillo, sin total; no se borra nada', async () => {
    const h = await offered();
    await say(h, 'Yeah, read it back to me.');
    const note = h.notes.find((n) => n.includes('hear what you have'));
    expect(note).toMatch(/one at a time.*Is that right\?/);
    expect(note).toMatch(/Remove or fix.*not right/);
    expect(note).toMatch(/What else can I get you\?/);
    expect(note).toMatch(/No total/);
    expect(h.notes).not.toContain('[clearOrder]');
    expect(h.received.at(-1)).toBe('Yeah, read it back to me.');
    h.session.dispose();
  });

  it('escoge "start over": el pedido queda vacío y se le pide que diga sus platillos', async () => {
    const h = await offered();
    await say(h, "Let's just start over.");
    expect(h.notes).toContain('[clearOrder]');
    expect(h.state.items).toBe(0);
    expect(h.spoken().at(-1)).toBe(RESUME_RESTART.en);
    await say(h, 'Two shrimp hibachi.');
    expect(h.received.at(-1)).toBe('Two shrimp hibachi.');
    h.session.dispose();
  });

  it('contesta con platillos sin escoger: se borra lo anterior y se anota lo nuevo', async () => {
    const h = await offered();
    await say(h, 'Two shrimp hibachi, one with no vegetables.');
    expect(h.notes).toContain('[clearOrder]');
    expect(h.notes.some((n) => n.includes('told their dishes again'))).toBe(
      true,
    );
    expect(h.received.at(-1)).toBe(
      'Two shrimp hibachi, one with no vegetables.',
    );
    h.session.dispose();
  });

  it('respuesta confusa: opción 1 (repetir lo que hay)', async () => {
    const h = await offered();
    await say(h, 'Um, what? I guess whatever works for you.');
    expect(h.notes.some((n) => n.includes('hear what you have'))).toBe(true);
    expect(h.notes).not.toContain('[clearOrder]');
    h.session.dispose();
  });

  it('"Hello?" justo después del aviso: "Yes, I\'m here!" y luego según el pedido', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const h = harness('en', 2);
      h.session.onAnswered();
      await jest.advanceTimersByTimeAsync(50);
      h.session.onSpeakEnded();
      for (const t of TELE) {
        h.session.onTranscript(t, true);
        await jest.advanceTimersByTimeAsync(100);
        h.session.onSpeakEnded();
        await jest.advanceTimersByTimeAsync(3_000);
      }
      expect(h.spoken().at(-1)).toBe(NOISE_WARNING.en);
      h.session.onTranscript('Hello?', true);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(h.spoken().at(-1)).toBe(`Yes, I'm here! ${RESUME_OPTIONS.en}`);
      h.session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });
});
