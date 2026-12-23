import type { ReplyHandlers, ReplyResult } from '../ai/conversation';
import type { CallCommands } from '../telnyx/call-commands';
import { CallSession, ConversationLike, cancelsTransfer } from './call-session';

/**
 * Mientras se transfiere al gerente no se escucha al cliente, salvo "never mind" / "no wait"; si la
 * transferencia no se hace o falla, se vuelve a escuchar normal (decisión de Nick, 22 dic., tras Leeds
 * 21 dic. 1:20 PM: un "Transfer me." repetido pidió otra respuesta y una segunda transferencia).
 */
type Turn = {
  /** El modelo avisa que llamó transfer_to_manager y tarda en terminar. */
  transfer?: boolean;
  /** La herramienta se rechazó: la respuesta termina sin transferir. */
  rejected?: boolean;
  say: string;
};

function setup(turns: Turn[]) {
  const received: string[] = [];
  const calls: string[] = [];
  const cancels: number[] = [];
  let release: (() => void) | undefined;
  const commands: CallCommands = {
    answer: () => (calls.push('answer'), Promise.resolve()),
    speak: () => (calls.push('speak'), Promise.resolve()),
    startTranscription: () => (
      calls.push('startTranscription'),
      Promise.resolve()
    ),
    stopTranscription: () => (
      calls.push('stopTranscription'),
      Promise.resolve()
    ),
    transfer: () => (calls.push('transfer'), Promise.resolve()),
    hangup: () => (calls.push('hangup'), Promise.resolve()),
  };
  const conversation: ConversationLike = {
    language: 'en',
    noteTransferCancelled: () => cancels.push(1),
    async reply(text: string, handlers: ReplyHandlers): Promise<ReplyResult> {
      received.push(text);
      const turn = turns.shift();
      if (!turn) throw new Error('guion agotado');
      if (turn.transfer) {
        handlers.onTool?.('transfer_to_manager');
        await new Promise<void>((r) => (release = r));
      }
      handlers.onToken(turn.say);
      return {
        spoken: turn.say,
        endCall: false,
        transfer: !!turn.transfer && !turn.rejected,
      };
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
      hangupGraceMs: 0,
      transferTarget: () => Promise.resolve('+12055550100'),
      log: () => undefined,
      error: () => undefined,
    },
  );
  const tick = () => new Promise((r) => setTimeout(r, 20));
  async function start(first: string) {
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded(); // saludo
    session.onTranscript(first, true);
    await tick();
  }
  return {
    session,
    calls,
    received,
    cancels,
    tick,
    start,
    finishReply: () => release?.(),
    transfers: () => calls.filter((c) => c === 'transfer').length,
  };
}

describe('cancelsTransfer', () => {
  it('solo "never mind" / "no wait" y parecidos cancelan', () => {
    for (const t of [
      'Never mind.',
      'nevermind',
      'No, wait!',
      'Cancel that.',
      "Don't transfer me",
      'No espere',
      'Mejor no',
    ])
      expect([t, cancelsTransfer(t)]).toEqual([t, true]);
    for (const t of [
      'Transfer me.',
      'Hello?',
      "I'll wait",
      'Yes please',
      'Okay',
    ])
      expect([t, cancelsTransfer(t)]).toEqual([t, false]);
  });
});

describe('Transferencia pedida: no se escucha al cliente salvo "never mind"', () => {
  it('Leeds 21 dic.: "Transfer me." repetido mientras el modelo transfiere no pide otra respuesta ni otra transferencia', async () => {
    const t = setup([
      { transfer: true, say: "One moment, I'll connect you with a manager." },
    ]);
    await t.start('Transfer me.');
    // Mientras la herramienta sigue en camino, el cliente lo repite.
    t.session.onTranscript('Transfer', false);
    t.session.onTranscript('Transfer me.', true);
    await t.tick();
    t.finishReply();
    await t.tick();
    await t.session.idle();
    t.session.onSpeakEnded(); // termina "One moment…"
    await t.tick();
    await t.session.idle();
    expect(t.received).toEqual(['Transfer me.']);
    expect(t.transfers()).toBe(1);
  });

  it('"never mind" antes de mandar el comando: no se transfiere y se le contesta', async () => {
    const t = setup([
      { transfer: true, say: "One moment, I'll connect you with a manager." },
      { say: 'Sure, what can I get you?' },
    ]);
    await t.start('Let me talk to a manager.');
    t.session.onTranscript('Never mind.', true);
    await t.tick();
    t.finishReply();
    await t.tick();
    await t.session.idle();
    t.session.onSpeakEnded();
    await t.tick();
    await t.session.idle();
    expect(t.transfers()).toBe(0);
    expect(t.cancels).toHaveLength(1);
    expect(t.received.at(-1)).toMatch(/never mind/i);
  });

  it('si la transferencia se rechaza, lo que dijo mientras tanto sí se contesta', async () => {
    const t = setup([
      {
        transfer: true,
        rejected: true,
        say: 'Sorry, no manager is available right now.',
      },
      { say: 'Sure.' },
    ]);
    await t.start('Let me talk to a manager.');
    t.session.onTranscript('Can I order then?', true);
    await t.tick();
    t.finishReply();
    await t.tick();
    await t.session.idle();
    t.session.onSpeakEnded();
    await t.tick();
    await t.session.idle();
    expect(t.transfers()).toBe(0);
    expect(t.received.at(-1)).toBe('Can I order then?');
  });

  it('si el gerente no contesta, se vuelve a escuchar y no se cuelga', async () => {
    const t = setup([
      { transfer: true, say: "One moment, I'll connect you with a manager." },
      { say: 'Sure, what can I get you?' },
    ]);
    await t.start('Transfer me.');
    t.finishReply();
    await t.tick();
    await t.session.idle();
    t.session.onSpeakEnded();
    await t.tick();
    await t.session.idle();
    expect(t.transfers()).toBe(1);
    t.session.onTransferFailed('no contestó (timeout)', 1);
    await t.tick();
    await t.session.idle();
    t.session.onSpeakEnded();
    expect(t.calls).not.toContain('hangup');
    expect(t.calls.filter((c) => c === 'startTranscription')).toHaveLength(2);
    t.session.onTranscript('Can I get a steak bowl?', true);
    await t.tick();
    await t.session.idle();
    expect(t.received.at(-1)).toBe('Can I get a steak bowl?');
  });
});

describe('Contestadora en la transferencia (23 dic.)', () => {
  function amdSetup() {
    const calls: string[] = [];
    const commands: CallCommands = {
      answer: () => (calls.push('answer'), Promise.resolve()),
      speak: () => (calls.push('speak'), Promise.resolve()),
      startTranscription: () => (
        calls.push('startTranscription'),
        Promise.resolve()
      ),
      stopTranscription: () => (
        calls.push('stopTranscription'),
        Promise.resolve()
      ),
      transfer: (_id, options) => (
        calls.push(`transfer:${options.answeringMachineDetection ?? 'none'}`),
        Promise.resolve()
      ),
      hangup: () => (calls.push('hangup'), Promise.resolve()),
    };
    const conversation: ConversationLike = {
      language: 'en',
      reply: (_t: string, h: ReplyHandlers) => {
        h.onToken("One moment, I'll connect you with a manager.");
        return Promise.resolve({
          spoken: "One moment, I'll connect you with a manager.",
          endCall: false,
          transfer: true,
        });
      },
    };
    const v = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
    const session = new CallSession(
      { callControlId: 'v3:abc', from: '+1', to: '+2' },
      {
        commands,
        startConversation: () => Promise.resolve(conversation),
        greeting: 'Hi',
        voice: { en: v, es: v },
        stt: { engine: 'Deepgram', model: 'nova-3', utteranceEndMs: 700 },
        hangupGraceMs: 0,
        transferTarget: () => Promise.resolve('+12055550100'),
        transferAmd: 'detect',
        onTransferUnanswered: () => calls.push('unanswered'),
        log: () => undefined,
        error: () => undefined,
      },
    );
    return { session, calls };
  }
  const tick = () => new Promise((r) => setTimeout(r, 20));
  async function transferNow(session: CallSession) {
    session.onAnswered();
    await session.idle();
    session.onSpeakEnded();
    session.onTranscript('Transfer me.', true);
    await tick();
    await session.idle();
    session.onSpeakEnded();
    await tick();
    await session.idle();
  }

  it('pide la detección al transferir; si contesta una contestadora, la IA retoma la llamada', async () => {
    const { session, calls } = amdSetup();
    await transferNow(session);
    expect(calls).toContain('transfer:detect');
    session.onTransferAnswered(1);
    expect(session.onTransferMachineResult('machine', 1)).toBe(true);
    await tick();
    await session.idle();
    expect(calls).not.toContain('hangup');
    expect(calls).toContain('unanswered');
    expect(calls.filter((c) => c === 'startTranscription')).toHaveLength(2);
  });

  it('si contesta una persona, queda transferida', async () => {
    const { session, calls } = amdSetup();
    await transferNow(session);
    session.onTransferAnswered(1);
    expect(session.onTransferMachineResult('human', 1)).toBe(false);
    expect(calls).not.toContain('unanswered');
    // Ya transferida: un fallo tardío de la pierna no la retoma.
    session.onTransferFailed('colgó', 1);
    await tick();
  });
});
