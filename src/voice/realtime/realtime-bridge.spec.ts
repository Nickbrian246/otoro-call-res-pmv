import { EventEmitter } from 'events';
import { WebSocket } from 'ws';
import type { Conversation } from '../../ai/conversation';
import { isGoodbye, RealtimeBridge } from './realtime-bridge';

/** WebSocket de mentiras: abierto, guarda lo que se le manda. */
class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sent: Record<string, unknown>[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.readyState = WebSocket.CLOSED;
  }
  /** Simula un evento de OpenAI. */
  emitJson(event: Record<string, unknown>) {
    this.emit('message', Buffer.from(JSON.stringify(event)));
  }
}

function setup(
  opts: { greeting?: boolean; manager?: string; direct?: boolean } = {},
) {
  const telnyx = new FakeSocket();
  const openai = new FakeSocket();
  const calls: string[] = [];
  const executeTool = jest.fn((name: string) =>
    Promise.resolve({
      result: { ok: true },
      endCall: name === 'end_call',
      transfer: false,
    }),
  );
  const conversation = {
    hasItems: false,
    isConfirmed: false,
    instructions: 'PROMPT',
    callState: 'STATE',
    noteCallerTurn: jest.fn(),
    noteReadBack: jest.fn(() => false),
    cancelReadBack: jest.fn(),
    orderVersion: 'v1',
    executeTool,
  } as unknown as Conversation;
  const bridge = new RealtimeBridge(
    { callControlId: 'c1', from: '+1', to: '+2' },
    telnyx as unknown as WebSocket,
    {
      config: { apiKey: 'k', model: 'm', voice: 'v' },
      commands: {
        hangup: () => (calls.push('hangup'), Promise.resolve()),
        transfer: (_id: string, o: { to: string }) => (
          calls.push(`transfer:${o.to}`),
          Promise.resolve()
        ),
      } as never,
      conversation,
      greeting: 'Otoro Hibachi. What can I get you?',
      directToManager: opts.direct,
      transferTarget: () => Promise.resolve(opts.manager ?? null),
      log: () => undefined,
      error: () => undefined,
      connect: () => openai as unknown as WebSocket,
    },
  );
  bridge.start('s1');
  openai.emit('open');
  // Por defecto el saludo ya terminó (sin audio): las pruebas parten de la plática normal.
  if (!opts.greeting) {
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
  }
  return { bridge, telnyx, openai, calls, conversation, executeTool };
}

describe('RealtimeBridge', () => {
  it('configura la sesión en µ-law, manda el estado y saluda', () => {
    const { openai } = setup();
    const [session, state, greet] = openai.sent;
    expect(session).toMatchObject({
      type: 'session.update',
      session: {
        instructions: 'PROMPT',
        audio: {
          input: { format: { type: 'audio/pcmu' } },
          output: { format: { type: 'audio/pcmu' }, voice: 'v' },
        },
      },
    });
    expect(state).toMatchObject({ type: 'conversation.item.create' });
    expect(greet).toMatchObject({ type: 'response.create' });
  });

  it('pasa el audio en los dos sentidos y se calla si el cliente habla', () => {
    const { bridge, telnyx, openai } = setup();
    bridge.onCallerAudio('AAAA');
    expect(openai.sent.at(-1)).toEqual({
      type: 'input_audio_buffer.append',
      audio: 'AAAA',
    });
    openai.emitJson({ type: 'response.output_audio.delta', delta: 'BBBB' });
    expect(telnyx.sent.at(-1)).toEqual({
      event: 'media',
      media: { payload: 'BBBB' },
      stream_id: 's1',
    });
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({ type: 'input_audio_buffer.speech_started' });
    expect(telnyx.sent.at(-1)).toEqual({ event: 'clear', stream_id: 's1' });
    expect(openai.sent.at(-1)).toEqual({ type: 'response.cancel' });
  });

  it('ejecuta las tools, devuelve el resultado y pide otra respuesta', async () => {
    const { openai, executeTool } = setup();
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({
      type: 'response.function_call_arguments.done',
      name: 'set_order_item',
      arguments: '{}',
      call_id: 'x1',
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(executeTool).toHaveBeenCalledWith('set_order_item', '{}');
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const types = openai.sent.slice(-3).map((e) => e.type);
    expect(types).toEqual([
      'conversation.item.create',
      'conversation.item.create',
      'response.create',
    ]);
  });

  it('si pide varias tools a la vez, pide UNA sola respuesta al terminar todas', async () => {
    const { openai, executeTool } = setup();
    const before = openai.sent.length;
    openai.emitJson({ type: 'response.created' });
    for (const id of ['a', 'b', 'c']) {
      openai.emitJson({
        type: 'response.function_call_arguments.done',
        name: 'set_order_item',
        arguments: '{}',
        call_id: id,
      });
    }
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(
      openai.sent.slice(before).some((e) => e.type === 'response.create'),
    ).toBe(false);
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(executeTool).toHaveBeenCalledTimes(3);
    expect(
      openai.sent.slice(before).filter((e) => e.type === 'response.create')
        .length,
    ).toBe(1);
  });

  it('cuelga después de la despedida, salvo que el cliente hable', async () => {
    jest.useFakeTimers();
    try {
      const { bridge, telnyx, openai, calls } = setup();
      openai.emitJson({ type: 'response.output_audio.delta', delta: 'AAAA' });
      openai.emitJson({
        type: 'response.function_call_arguments.done',
        name: 'end_call',
        arguments: '{}',
        call_id: 'x2',
      });
      await Promise.resolve();
      await Promise.resolve();
      openai.emitJson({
        type: 'response.done',
        response: { status: 'completed' },
      });
      // Telnyx recibe una marca tras la despedida y avisa cuando terminó de sonar.
      expect(telnyx.sent.at(-1)).toMatchObject({
        event: 'mark',
        mark: { name: 'r1' },
      });
      await jest.advanceTimersByTimeAsync(2_500);
      expect(calls).not.toContain('hangup'); // todavía sonando
      bridge.onMark('r1');
      await jest.advanceTimersByTimeAsync(1_500);
      expect(calls).not.toContain('hangup');
      await jest.advanceTimersByTimeAsync(1_100);
      expect(calls).toContain('hangup');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('isGoodbye', () => {
  it('reconoce despedidas', () => {
    expect(isGoodbye('Thank you, Nick! Have a great day!')).toBe(true);
    expect(isGoodbye("Please give us a call back whenever you're ready!")).toBe(
      true,
    );
    expect(isGoodbye('Perfect, anything else?')).toBe(false);
  });
});

describe('RealtimeBridge: despedida sin end_call', () => {
  const sayGoodbye = (
    bridge: ReturnType<typeof setup>['bridge'],
    openai: ReturnType<typeof setup>['openai'],
  ) => {
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({ type: 'response.output_audio.delta', delta: 'AAAA' });
    openai.emitJson({
      type: 'response.output_audio_transcript.done',
      transcript: "No problem, call us back whenever you're ready. Bye!",
    });
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    bridge.onMark('r1');
  };

  it('con el pedido vacío, una frase de despedida ya no cuelga (solo 3:30 y 5:00 o end_call)', async () => {
    jest.useFakeTimers();
    try {
      const { bridge, openai, calls } = setup();
      sayGoodbye(bridge, openai);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(calls).not.toContain('hangup');
    } finally {
      jest.useRealTimers();
    }
  });

  it('con el pedido confirmado, cuelga 2.5 s después de que suena la despedida, aunque el modelo no cuelgue', async () => {
    jest.useFakeTimers();
    try {
      const { bridge, openai, calls, conversation } = setup();
      (conversation as unknown as { isConfirmed: boolean }).isConfirmed = true;
      openai.emitJson({ type: 'response.created' });
      openai.emitJson({ type: 'response.output_audio.delta', delta: 'AAAA' });
      openai.emitJson({
        type: 'response.output_audio_transcript.done',
        transcript: "No problem, call us back whenever you're ready. Bye!",
      });
      openai.emitJson({
        type: 'response.done',
        response: { status: 'completed' },
      });
      bridge.onMark('r1');
      await jest.advanceTimersByTimeAsync(1_500);
      expect(calls).not.toContain('hangup');
      await jest.advanceTimersByTimeAsync(1_100);
      expect(calls).toContain('hangup');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('RealtimeBridge: end_call sin despedida', () => {
  it('si el modelo cuelga sin hablar, primero pide una despedida', async () => {
    const { openai } = setup();
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({
      type: 'response.function_call_arguments.done',
      name: 'end_call',
      arguments: '{}',
      call_id: 'x9',
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(openai.sent.at(-1)).toMatchObject({
      type: 'response.create',
      response: { tool_choice: 'none' },
    });
  });
});

describe('RealtimeBridge: llamadas sin pedido por etapas', () => {
  const farewellSent = (sent: Record<string, unknown>[]) =>
    sent.filter(
      (e) =>
        e.type === 'response.create' &&
        (e.response as { tool_choice?: string } | undefined)?.tool_choice ===
          'none' &&
        // El saludo también va sin tools, pero sin contexto (input vacío): no es una despedida.
        !(e.response as { input?: unknown } | undefined)?.input,
    ).length;

  it('3:30: si el cliente contesta de verdad, se calla y sigue la plática', async () => {
    jest.useFakeTimers();
    try {
      const { telnyx, openai, calls } = setup();
      await jest.advanceTimersByTimeAsync(210_000);
      expect(farewellSent(openai.sent)).toBe(1);
      openai.emitJson({ type: 'response.created' });
      openai.emitJson({ type: 'input_audio_buffer.speech_started' }); // no corta por ruido
      expect(telnyx.sent.at(-1)?.event).not.toBe('clear');
      openai.emitJson({
        type: 'conversation.item.input_audio_transcription.completed',
        transcript: 'Wait, I want a chicken bowl',
      });
      expect(telnyx.sent.at(-1)?.event).toBe('clear');
      openai.emitJson({
        type: 'response.done',
        response: { status: 'cancelled' },
      });
      expect(openai.sent.at(-1)).toEqual({ type: 'response.create' });
      await jest.advanceTimersByTimeAsync(10_000);
      expect(calls).not.toContain('hangup');
    } finally {
      jest.useRealTimers();
    }
  });

  it('5:00: interrumpe, se despide y cuelga aunque el cliente siga hablando', async () => {
    jest.useFakeTimers();
    try {
      const { bridge, telnyx, openai, calls } = setup();
      // Se queda platicando: la despedida de 3:30 se interrumpe.
      for (const at of [210_000]) {
        await jest.advanceTimersByTimeAsync(at);
        openai.emitJson({
          type: 'conversation.item.input_audio_transcription.completed',
          transcript: 'Hold on, let me tell you something',
        });
      }
      openai.emitJson({ type: 'response.created' }); // la IA está hablando
      await jest.advanceTimersByTimeAsync(90_000); // 5:00
      expect(openai.sent).toContainEqual({ type: 'response.cancel' });
      expect(telnyx.sent.at(-1)?.event).toBe('clear');
      openai.emitJson({
        type: 'response.done',
        response: { status: 'cancelled' },
      });
      openai.emitJson({ type: 'response.created' });
      openai.emitJson({ type: 'response.output_audio.delta', delta: 'AAAA' });
      openai.emitJson({
        type: 'conversation.item.input_audio_transcription.completed',
        transcript: 'No wait, one more thing',
      });
      openai.emitJson({
        type: 'response.done',
        response: { status: 'completed' },
      });
      bridge.onMark(
        String(
          telnyx.sent.at(-1)?.mark &&
            (telnyx.sent.at(-1)?.mark as { name: string }).name,
        ),
      );
      await jest.advanceTimersByTimeAsync(2_600);
      expect(calls).toContain('hangup');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('RealtimeBridge: despedida de los 3:30', () => {
  it('un ruido no la corta y cuelga al terminar; si el cliente habla, no cuelga', async () => {
    jest.useFakeTimers();
    try {
      const { bridge, telnyx, openai, calls } = setup();
      await jest.advanceTimersByTimeAsync(210_000);
      expect(openai.sent.at(-1)).toMatchObject({
        type: 'response.create',
        response: { tool_choice: 'none' },
      });
      openai.emitJson({ type: 'response.created' });
      openai.emitJson({ type: 'response.output_audio.delta', delta: 'AAAA' });
      openai.emitJson({ type: 'input_audio_buffer.speech_started' }); // eco o ruido
      expect(telnyx.sent.at(-1)).not.toMatchObject({ event: 'clear' });
      openai.emitJson({
        type: 'response.done',
        response: { status: 'completed' },
      });
      bridge.onMark('r1');
      await jest.advanceTimersByTimeAsync(2_600);
      expect(calls).toContain('hangup');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('RealtimeBridge: lectura del pedido, totales y despedida de 5:00', () => {
  const flush = () => new Promise((r) => setImmediate(r));
  const tool = (openai: FakeSocket, name: string, id: string) =>
    openai.emitJson({
      type: 'response.function_call_arguments.done',
      name,
      arguments: '{}',
      call_id: id,
    });
  const creates = (openai: FakeSocket, from: number) =>
    openai.sent.slice(from).filter((e) => e.type === 'response.create').length;

  it('si ya dijo "anything else?" junto con anotar el platillo, no pide otra respuesta', async () => {
    const { openai } = setup();
    const before = openai.sent.length;
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({ type: 'response.output_audio.delta', delta: 'AAAA' });
    tool(openai, 'set_order_item', 'a1');
    openai.emitJson({
      type: 'response.output_audio_transcript.done',
      transcript: 'Perfect, anything else?',
    });
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    await flush();
    expect(creates(openai, before)).toBe(0);
  });

  it('un total dicho junto con un cambio no cuenta como lectura y se pide otra respuesta', async () => {
    const { openai, conversation, executeTool } = setup();
    executeTool.mockImplementationOnce(() => {
      (conversation as unknown as { orderVersion: string }).orderVersion = 'v2';
      return Promise.resolve({
        result: { ok: true },
        endCall: false,
        transfer: false,
      });
    });
    const before = openai.sent.length;
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({ type: 'response.output_audio.delta', delta: 'AAAA' });
    tool(openai, 'set_order_item', 'b1');
    openai.emitJson({
      type: 'response.output_audio_transcript.done',
      transcript:
        'Your total is forty dollars before tax. Does that sound right?',
    });
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    await flush();
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(conversation.noteReadBack).not.toHaveBeenCalled();
    expect(creates(openai, before)).toBe(1);
  });

  it('si el cliente interrumpe la lectura antes de que termine, no cuenta', () => {
    const { openai, conversation } = setup();
    (conversation.noteReadBack as jest.Mock).mockReturnValue(true);
    openai.emitJson({ type: 'response.created' });
    // ~10 s de audio
    openai.emitJson({
      type: 'response.output_audio.delta',
      delta: 'A'.repeat(108_000),
    });
    openai.emitJson({
      type: 'response.output_audio_transcript.done',
      transcript:
        "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
    });
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(conversation.noteReadBack).toHaveBeenCalled();
    openai.emitJson({ type: 'input_audio_buffer.speech_started' });
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(conversation.cancelReadBack).toHaveBeenCalled();
  });

  it('5:00: espera a que se cancele lo que decía y luego se despide completa', async () => {
    jest.useFakeTimers();
    try {
      const { openai } = setup();
      await jest.advanceTimersByTimeAsync(299_000);
      openai.emitJson({ type: 'response.created' }); // la IA está hablando
      const before = openai.sent.length;
      await jest.advanceTimersByTimeAsync(1_000); // 5:00
      expect(openai.sent.slice(before)).toContainEqual({
        type: 'response.cancel',
      });
      const farewell = (e: Record<string, unknown>) =>
        e.type === 'response.create' &&
        (e.response as { tool_choice?: string } | undefined)?.tool_choice ===
          'none';
      expect(openai.sent.slice(before).some(farewell)).toBe(false);
      openai.emitJson({
        type: 'response.done',
        response: { status: 'cancelled' },
      });
      await jest.advanceTimersByTimeAsync(0);
      expect(openai.sent.slice(before).some(farewell)).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('si solo dijo "let me check" con get_order, sí se pide la respuesta siguiente (sin silencio)', async () => {
    const { openai } = setup();
    const before = openai.sent.length;
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({ type: 'response.output_audio.delta', delta: 'AAAA' });
    tool(openai, 'get_order', 'c1');
    openai.emitJson({
      type: 'response.output_audio_transcript.done',
      transcript: 'Sure, let me pull up your order.',
    });
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    await flush();
    expect(creates(openai, before)).toBe(1);
  });

  it('un turno del cliente dicho antes de la lectura (transcripción tardía) no cuenta como respuesta', () => {
    jest.useFakeTimers();
    try {
      const { openai, conversation } = setup();
      (conversation.noteReadBack as jest.Mock).mockReturnValue(true);
      openai.emitJson({
        type: 'input_audio_buffer.speech_started',
        item_id: 'u1',
      });
      openai.emitJson({ type: 'input_audio_buffer.committed', item_id: 'u1' });
      openai.emitJson({ type: 'response.created' }); // mismo milisegundo que el commit
      openai.emitJson({
        type: 'response.output_audio_transcript.done',
        transcript:
          "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
      });
      openai.emitJson({
        type: 'response.done',
        response: { status: 'completed' },
      });
      openai.emitJson({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'u1',
        transcript: "that's all, thanks",
      });
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(conversation.noteCallerTurn).toHaveBeenLastCalledWith(
        "that's all, thanks",
        true,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('transferencia pedida sin decir nada: se intenta transferir y no se queda atorada', async () => {
    jest.useFakeTimers();
    try {
      const { openai, executeTool } = setup();
      executeTool.mockImplementationOnce(() =>
        Promise.resolve({
          result: { ok: true },
          endCall: false,
          transfer: true,
        }),
      );
      openai.emitJson({ type: 'response.created' });
      tool(openai, 'transfer_to_manager', 't1');
      await jest.advanceTimersByTimeAsync(0);
      openai.emitJson({
        type: 'response.done',
        response: { status: 'completed' },
      });
      await jest.advanceTimersByTimeAsync(3_000);
      // Sin gerente disponible (en esta prueba): se le avisa al modelo, no se queda en silencio.
      expect(JSON.stringify(openai.sent)).toContain('The transfer failed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('un "sí" que el cliente empieza a decir después de la lectura sí cuenta', () => {
    const { openai, conversation } = setup();
    (conversation.noteReadBack as jest.Mock).mockReturnValue(true);
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({
      type: 'response.output_audio_transcript.done',
      transcript:
        "Okay, let's confirm your order: one California Roll. Your total is six dollars before tax. Does that sound right?",
    });
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    openai.emitJson({
      type: 'input_audio_buffer.speech_started',
      item_id: 'u2',
    });
    openai.emitJson({ type: 'input_audio_buffer.committed', item_id: 'u2' });
    openai.emitJson({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u2',
      transcript: 'yes',
    });
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(conversation.noteCallerTurn).toHaveBeenLastCalledWith('yes', false);
  });

  it('el saludo no se corta si el cliente dice "hello?" al contestar, y luego se le contesta', () => {
    const { bridge, openai, telnyx } = setup({ greeting: true });
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({ type: 'response.output_audio.delta', delta: 'AAAA' });
    openai.emitJson({
      type: 'input_audio_buffer.speech_started',
      item_id: 'g1',
    });
    expect(telnyx.sent.some((e) => e.event === 'clear')).toBe(false);
    openai.emitJson({ type: 'input_audio_buffer.committed', item_id: 'g1' });
    openai.emitJson({
      type: 'response.done',
      response: { status: 'completed' },
    });
    const before = openai.sent.length;
    bridge.onMark('r1');
    expect(
      openai.sent.slice(before).some((e) => e.type === 'response.create'),
    ).toBe(true);
  });
});

describe('RealtimeBridge: guardián de silencio', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('si la IA no contesta, primero le pide contestar y luego pasa la llamada al gerente', async () => {
    const { openai, calls } = setup({ manager: '+12055550000' });
    const before = openai.sent.length;
    openai.emitJson({ type: 'input_audio_buffer.committed', item_id: 'i1' });
    await jest.advanceTimersByTimeAsync(9_100);
    const nudges = openai.sent
      .slice(before)
      .filter((e) => e.type === 'response.create');
    expect(nudges.length).toBe(1);
    expect(calls).toEqual([]);
    await jest.advanceTimersByTimeAsync(9_100);
    expect(calls).toEqual(['transfer:+12055550000']);
  });

  it('si la IA contesta (suena), el guardián no hace nada', async () => {
    const { openai, calls } = setup({ manager: '+12055550000' });
    const before = openai.sent.length;
    openai.emitJson({ type: 'input_audio_buffer.committed', item_id: 'i1' });
    openai.emitJson({ type: 'response.created' });
    openai.emitJson({
      type: 'response.output_audio.delta',
      delta: 'AAAA',
      item_id: 'a1',
    });
    await jest.advanceTimersByTimeAsync(20_000);
    expect(
      openai.sent.slice(before).filter((e) => e.type === 'response.create')
        .length,
    ).toBe(0);
    expect(calls.filter((c) => c.startsWith('transfer'))).toEqual([]);
  });

  it('si volvió a marcar tras una llamada sin pedido, al terminar el saludo pasa al gerente', async () => {
    const { calls } = setup({ direct: true, manager: '+1555' });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(calls).toEqual(['transfer:+1555']);
  });

  it('sin esa marca, después del saludo no transfiere', async () => {
    const { calls } = setup({ manager: '+1555' });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(calls).toEqual([]);
  });
});
