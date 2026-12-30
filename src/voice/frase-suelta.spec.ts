import type { ReplyHandlers } from '../ai/conversation';
import {
  CallSession,
  isLoosePhrase,
  isOrderRequestOnly,
  LOOSE_CHECK,
  LOOSE_GO_AHEAD,
} from './call-session';
import { readFileSync } from 'fs';
import { join } from 'path';

const SYSTEM_PROMPT_RULES_FOR_TEST = {
  prompt: readFileSync(join(__dirname, '../ai/prompt.ts'), 'utf8'),
  classifier: readFileSync(join(__dirname, '../ai/conversation.ts'), 'utf8'),
};

describe('Frase suelta al inicio (Homewood 23 dic. 6:21 pm)', () => {
  it('reconoce frases sueltas y deja pasar pedidos, preguntas, saludos y despedidas', () => {
    for (const t of [
      "I don't know.",
      'We are going upstairs.',
      'Mm, he said that.',
    ])
      expect(isLoosePhrase(t)).toBe(true);
    for (const t of [
      'Chicken bowl.',
      'Two please.',
      'Can I place an order?',
      'What time do you close?',
      'Hello?',
      'Hi, how are you?',
      'Never mind, bye.',
      'Manager.',
      'I want the hibachi steak special with no onions please now',
    ])
      expect(isLoosePhrase(t)).toBe(false);
  });

  it('"Can I place an order?" sin platillo no lleva "Writing that down"; con platillo sí', () => {
    expect(isOrderRequestOnly('Can I place an order for pickup, please?')).toBe(
      true,
    );
    expect(isOrderRequestOnly('Yes, I wanna order.')).toBe(true);
    expect(isOrderRequestOnly('Can I place an order? Two chicken bowls.')).toBe(
      false,
    );
    expect(isOrderRequestOnly('Chicken bowl.')).toBe(false);
  });

  function setup() {
    const said: string[] = [];
    const asked: string[] = [];
    const conv = {
      language: 'en' as const,
      hasItems: false,
      closingStep: 'ordering' as const,
      matchItem: () => undefined,
      noteAside: () => undefined,
      reply: (t: string, h: ReplyHandlers) => {
        asked.push(t);
        h.onToken('Perfect, anything else?');
        return Promise.resolve({
          spoken: 'Perfect, anything else?',
          endCall: false,
          transfer: false,
        });
      },
    };
    const session = new CallSession(
      { callControlId: 'v3:loose', from: '+1', to: '+2' },
      {
        commands: {
          answer: () => Promise.resolve(),
          speak: (_id, text) => (said.push(text), Promise.resolve()),
          startTranscription: () => Promise.resolve(),
          stopTranscription: () => Promise.resolve(),
          transfer: () => Promise.resolve(),
          hangup: () => Promise.resolve(),
        },
        startConversation: () => Promise.resolve(conv),
        greeting: 'Hi',
        voice: {
          en: { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' },
          es: { sttLanguage: 'es', ttsLanguage: 'es-US', ttsVoice: 'v' },
        },
        stt: { engine: 'Deepgram', model: 'nova-3' },
        transferTarget: () => Promise.resolve(null),
        looseCheckMs: 5_000,
        log: () => undefined,
        error: () => undefined,
      },
    );
    return { session, said, asked };
  }

  it('frase suelta al inicio: se queda callada 5 s y luego pregunta si quiere ordenar (una vez)', async () => {
    jest.useFakeTimers();
    try {
      const { session, said, asked } = setup();
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript("I don't know.", true);
      await jest.advanceTimersByTimeAsync(3_000);
      // Nada de "No rush…" ni frase fija: callada.
      expect(said.filter((s) => s !== said[0])).toEqual([]);
      expect(said).not.toContain(LOOSE_GO_AHEAD.en);
      // Otra frase suelta vuelve a contar los 5 s.
      session.onTranscript('We are going upstairs.', true);
      await jest.advanceTimersByTimeAsync(4_000);
      expect(said).not.toContain(LOOSE_CHECK.en);
      await jest.advanceTimersByTimeAsync(2_000);
      expect(said.filter((s) => s === LOOSE_CHECK.en)).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(said.filter((s) => s === LOOSE_CHECK.en)).toHaveLength(1);
      expect(asked).toEqual([]);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('si después pide algo, va al modelo y ya no se pregunta si quiere ordenar', async () => {
    jest.useFakeTimers();
    try {
      const { session, said, asked } = setup();
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(10);
      session.onSpeakEnded();
      session.onTranscript("I don't know.", true);
      await jest.advanceTimersByTimeAsync(3_000);
      expect(said).not.toContain(LOOSE_GO_AHEAD.en);
      session.onTranscript('Can I get a chicken bowl?', true);
      await jest.advanceTimersByTimeAsync(15_000);
      expect(asked).toEqual(['Can I get a chicken bowl?']);
      expect(said).not.toContain(LOOSE_CHECK.en);
      session.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('"Goodbye" tras "anything else?" con platillos = ya terminó, no cancelar (prompt y clasificador)', () => {
    expect(SYSTEM_PROMPT_RULES_FOR_TEST.prompt).toMatch(
      /"Goodbye" or "bye" as the answer to "anything else\?" with items recorded means they're done ordering/,
    );
    expect(SYSTEM_PROMPT_RULES_FOR_TEST.classifier).toMatch(
      /goodbye\/bye after being asked for anything else/,
    );
  });
});
