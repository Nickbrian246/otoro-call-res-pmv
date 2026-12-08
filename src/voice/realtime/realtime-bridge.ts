import { WebSocket } from 'ws';
import type { Conversation } from '../../ai/conversation';
import { ORDER_TOOLS } from '../../ai/prompt';
import type { CallCommands } from '../../telnyx/call-commands';
import { encodeClientState } from '../../telnyx/client-state';

/**
 * Modo de voz en tiempo real (prototipo): el audio de la llamada va por WebSocket de Telnyx a
 * OpenAI Realtime y de regreso, sin pasar por texto. OpenAI escucha, decide el turno y habla;
 * las tools (pedido, confirmar, colgar, gerente) se ejecutan aquí con la misma Conversation y
 * las mismas reglas del modo normal.
 *
 * Formato: G.711 µ-law 8 kHz en los dos lados (Telnyx PCMU = OpenAI audio/pcmu).
 */

/** µ-law a 8 kHz: 8000 bytes por segundo de audio. */
const PCMU_BYTES_PER_SECOND = 8000;
/** Espera tras terminar de hablar antes de colgar o transferir (si el cliente habla, se cancela). */
const AFTER_SPEECH_GRACE_MS = 2_500;
/** Si la marca de Telnyx no llega, margen extra sobre lo calculado (el audio empieza a sonar con retraso). */
const FALLBACK_EXTRA_MS = 3_000;
/** Despedida cordial cuando pasan 2 minutos sin pedido (se dice tal cual y luego se cuelga). */
const NO_ORDER_FAREWELL =
  "I'll give you a moment to look over the menu. Please give us a call back whenever you're ready, and we'll be happy to take your order. Thank you for calling, have a great night!";
/** Sin pedido a los 2 minutos: la IA pide amablemente el pedido o invita a llamar después. */
const NO_ORDER_NUDGE_MS = 120_000;
/** Duración máxima de una llamada (por si queda abierta sola). */
const MAX_CALL_MS = 15 * 60_000;
/** Lo que se espera a que llegue la transcripción del "sí" antes de confirmar. */
const TRANSCRIPT_WAIT_MS = 2_500;

/** La IA se está despidiendo ("Have a great day!", "Bye!", "call us back when you're ready"). */
export function isGoodbye(said: string): boolean {
  return /\b(bye|goodbye|have a (great|good|nice|wonderful|lovely) (day|night|evening|one)|see you|take care|call (us )?back|talk to you (soon|later))\b/i.test(
    said,
  );
}

export interface RealtimeConfig {
  apiKey: string;
  model: string;
  voice: string;
}

export interface RealtimeCall {
  callControlId: string;
  from: string;
  to: string;
}

export interface RealtimeDeps {
  config: RealtimeConfig;
  commands: CallCommands;
  conversation: Conversation;
  greeting: string;
  transferTarget: () => Promise<string | null>;
  log: (message: string) => void;
  error: (message: string) => void;
  /** Para pruebas: abre la conexión con OpenAI. */
  connect?: (url: string, headers: Record<string, string>) => WebSocket;
}

type Json = Record<string, unknown>;

export class RealtimeBridge {
  private openai?: WebSocket;
  private streamId = '';
  private ended = false;
  /** Bytes de audio enviados en la respuesta actual y cuándo empezó a sonar (para saber cuándo termina). */
  private responseAudioBytes = 0;
  private responseAudioStart = 0;
  private after?: 'hangup' | 'transfer';
  /** Hay una respuesta de OpenAI en curso (para no mandar response.cancel de más). */
  private responding = false;
  /**
   * Marca de Telnyx enviada tras el último audio: Telnyx la regresa cuando ese audio terminó de
   * SONAR en la llamada. Colgar se cuenta desde ahí (no desde que se mandó), así no se corta la despedida.
   */
  private pendingMark = '';
  private markCount = 0;
  /** Turnos del cliente cuya transcripción aún no llega. */
  private pendingTranscripts = 0;
  private nudgeTimer?: NodeJS.Timeout;
  /**
   * Se está diciendo la despedida fija de los 2 minutos: un ruido o eco no la corta. Si el cliente de verdad
   * dice algo (llega su transcripción), se cancela el colgado y la plática sigue.
   */
  private farewellPlaying = false;
  /** El modelo colgó sin despedirse: al terminar su respuesta se le pide una despedida corta. */
  private needGoodbye = false;
  private maxTimer?: NodeJS.Timeout;
  private afterTimer?: NodeJS.Timeout;

  constructor(
    readonly call: RealtimeCall,
    private readonly telnyx: WebSocket,
    private readonly deps: RealtimeDeps,
  ) {}

  private get id() {
    return this.call.callControlId;
  }

  /** Telnyx mandó "start": abre OpenAI Realtime y saluda. */
  start(streamId: string): void {
    this.streamId = streamId;
    const { apiKey, model } = this.deps.config;
    const url = `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`;
    const headers = { Authorization: `Bearer ${apiKey}` };
    const ws = (this.openai = this.deps.connect
      ? this.deps.connect(url, headers)
      : new WebSocket(url, { headers }));
    ws.on('open', () => this.onOpenAiOpen());
    ws.on('message', (data: Buffer) => this.onOpenAiMessage(data));
    ws.on('error', (e) => this.deps.error(`[${this.id}] OpenAI: ${e.message}`));
    ws.on('close', () => {
      if (!this.ended) this.deps.log(`[${this.id}] OpenAI cerró la conexión`);
    });
  }

  /** Telnyx terminó de reproducir hasta esta marca. */
  onMark(name: string): void {
    // Una marca vieja (de una respuesta anterior) no cuenta si ya está sonando otra.
    if (this.responding || name !== this.pendingMark) return;
    this.pendingMark = '';
    if (!this.after) return;
    clearTimeout(this.afterTimer);
    this.afterTimer = setTimeout(
      () => void this.runAfter(),
      AFTER_SPEECH_GRACE_MS,
    );
  }

  /** Audio del cliente (base64 µ-law) desde Telnyx. */
  onCallerAudio(payload: string): void {
    this.sendOpenAi({ type: 'input_audio_buffer.append', audio: payload });
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.afterTimer);
    clearTimeout(this.nudgeTimer);
    clearTimeout(this.maxTimer);
    this.openai?.close();
  }

  private onOpenAiOpen(): void {
    const c = this.deps.conversation;
    this.sendOpenAi({
      type: 'session.update',
      session: {
        type: 'realtime',
        instructions: c.instructions,
        tools: ORDER_TOOLS.map((t) =>
          t.type === 'function'
            ? {
                type: 'function',
                name: t.function.name,
                description: t.function.description,
                parameters: t.function.parameters,
              }
            : t,
        ),
        tool_choice: 'auto',
        audio: {
          input: {
            format: { type: 'audio/pcmu' },
            // semantic_vad: decide el fin de turno por lo que se dijo, no solo por silencio
            // (corta menos a quien hace pausas a media frase).
            // 'medium': deja terminar la idea antes de contestar y no se interrumpe por ruidos.
            turn_detection: { type: 'semantic_vad', eagerness: 'medium' },
            // Transcripción de lo que dice el cliente: para exigir un "sí" real antes de confirmar.
            transcription: { model: 'gpt-4o-mini-transcribe' },
          },
          output: {
            format: { type: 'audio/pcmu' },
            voice: this.deps.config.voice,
          },
        },
      },
    });
    this.addSystemNote(c.callState);
    this.nudgeTimer = setTimeout(
      () => this.nudgeIfNoOrder(),
      NO_ORDER_NUDGE_MS,
    ).unref();
    this.maxTimer = setTimeout(() => {
      this.deps.log(`[${this.id}] duración máxima: se cuelga`);
      void this.deps.commands.hangup(this.id).catch(() => undefined);
    }, MAX_CALL_MS).unref();
    // El saludo, tal cual.
    this.sendOpenAi({
      type: 'response.create',
      response: {
        instructions: `Say exactly this greeting and nothing else: "${this.deps.greeting}"`,
      },
    });
  }

  private onOpenAiMessage(data: Buffer): void {
    let event: Json;
    try {
      event = JSON.parse(data.toString()) as Json;
    } catch {
      return;
    }
    switch (event.type) {
      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        const delta = event.delta as string;
        if (!delta) return;
        if (!this.responseAudioBytes) this.responseAudioStart = Date.now();
        this.responseAudioBytes += Math.floor((delta.length * 3) / 4);
        this.sendTelnyx({ event: 'media', media: { payload: delta } });
        return;
      }

      case 'response.created':
        this.responding = true;
        // Empieza a hablar otra vez: el colgado se vuelve a contar al terminar esta respuesta.
        clearTimeout(this.afterTimer);
        this.pendingMark = '';
        return;

      case 'input_audio_buffer.speech_started':
        // Durante la despedida de los 2 minutos no se corta por un ruido: se decide con la transcripción.
        if (this.farewellPlaying) return;
        // El cliente habla: se calla al instante (barge-in) y no se cuelga.
        this.sendTelnyx({ event: 'clear' });
        if (this.responding) this.sendOpenAi({ type: 'response.cancel' });
        this.responseAudioBytes = 0;
        if (this.after) {
          this.after = undefined;
          clearTimeout(this.afterTimer);
        }
        return;

      case 'input_audio_buffer.committed':
        this.pendingTranscripts++;
        return;

      case 'conversation.item.input_audio_transcription.completed': {
        this.pendingTranscripts = Math.max(0, this.pendingTranscripts - 1);
        const said = ((event.transcript as string) ?? '').trim();
        if (said) {
          this.deps.log(`[${this.id}] cliente: ${said}`);
          this.deps.conversation.noteCallerTurn(said);
          if (this.farewellPlaying) {
            // Habló de verdad durante la despedida: no se cuelga; el modelo le contesta.
            this.farewellPlaying = false;
            this.after = undefined;
            clearTimeout(this.afterTimer);
          }
        }
        return;
      }

      case 'conversation.item.input_audio_transcription.failed':
        this.pendingTranscripts = Math.max(0, this.pendingTranscripts - 1);
        return;

      case 'response.function_call_arguments.done':
        void this.runTool(
          event.name as string,
          event.arguments as string,
          event.call_id as string,
        );
        return;

      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        this.onAssistantSaid((event.transcript as string) ?? '');
        return;

      case 'response.done':
        this.onResponseDone(event);
        return;

      case 'error':
        this.deps.error(
          `[${this.id}] OpenAI error: ${JSON.stringify(event.error).slice(0, 300)}`,
        );
        return;

      default:
        return;
    }
  }

  private async runTool(name: string, args: string, callId: string) {
    const c = this.deps.conversation;
    // Antes de confirmar se espera a saber qué dijo el cliente (el "sí").
    if (name === 'confirm_order') {
      const until = Date.now() + TRANSCRIPT_WAIT_MS;
      while (this.pendingTranscripts > 0 && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    const { result, endCall, transfer } = await c.executeTool(name, args);
    this.sendOpenAi({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(result),
      },
    });
    this.addSystemNote(c.callState);
    if (endCall) {
      this.after = 'hangup';
      // Colgó sin decir nada en esta respuesta: primero se despide.
      if (!this.responseAudioBytes) this.needGoodbye = true;
    } else if (transfer) this.after = 'transfer';
    // Pedido confirmado: tras la despedida se cuelga solo (aunque el modelo olvide end_call),
    // salvo que el cliente siga hablando.
    else if (
      name === 'confirm_order' &&
      (result as { ok?: boolean }).ok === true
    ) {
      this.after = 'hangup';
      this.sendOpenAi({ type: 'response.create' });
      return;
    }
    // Tras colgar o transferir no se pide otra respuesta: la despedida ya se dijo.
    if (!endCall && !transfer) this.sendOpenAi({ type: 'response.create' });
  }

  private onResponseDone(event: Json) {
    this.responding = false;
    const response = event.response as { status?: string } | undefined;
    if (response?.status === 'cancelled') return;
    const hadAudio = this.responseAudioBytes > 0;
    // Respaldo por si Telnyx no regresa la marca: lo que falta por sonar según los bytes enviados.
    const audioMs = (this.responseAudioBytes / PCMU_BYTES_PER_SECOND) * 1000;
    const remaining = Math.max(
      0,
      this.responseAudioStart + audioMs - Date.now(),
    );
    this.responseAudioBytes = 0;
    if (hadAudio) {
      this.pendingMark = `r${++this.markCount}`;
      this.sendTelnyx({ event: 'mark', mark: { name: this.pendingMark } });
    }
    if (this.after && !hadAudio && this.needGoodbye) {
      this.needGoodbye = false;
      this.sendOpenAi({
        type: 'response.create',
        response: {
          instructions:
            'Say a short, warm goodbye: thank the caller for calling and wish them a great day. Nothing else.',
          tool_choice: 'none',
        },
      });
      return;
    }
    // Una respuesta sin audio (solo una tool) no es la despedida: se espera la siguiente.
    if (!this.after || !hadAudio) return;
    clearTimeout(this.afterTimer);
    this.afterTimer = setTimeout(
      () => void this.runAfter(),
      remaining + FALLBACK_EXTRA_MS + AFTER_SPEECH_GRACE_MS,
    );
  }

  /**
   * Si la IA se despidió y no hay un pedido abierto (está vacío o ya se confirmó), se cuelga 2 s después de que
   * termine de sonar la despedida, aunque el modelo no llame end_call. Si el cliente habla, no se cuelga.
   */
  private onAssistantSaid(said: string) {
    if (said.trim()) this.deps.log(`[${this.id}] asistente: ${said.trim()}`);
    const c = this.deps.conversation;
    if (!isGoodbye(said) || (c.hasItems && !c.isConfirmed)) return;
    this.after = this.after ?? 'hangup';
    // Si la respuesta ya terminó, se espera su marca (o, si no hubo audio, solo el margen).
    if (!this.responding && !this.pendingMark) {
      clearTimeout(this.afterTimer);
      this.afterTimer = setTimeout(
        () => void this.runAfter(),
        AFTER_SPEECH_GRACE_MS,
      );
    }
  }

  private async runAfter() {
    const action = this.after;
    this.after = undefined;
    if (!action || this.ended) return;
    try {
      if (action === 'hangup') {
        await this.deps.commands.hangup(this.id);
        return;
      }
      const target = await this.deps.transferTarget();
      if (!target) {
        this.addSystemNote(
          'The transfer failed: no manager answered. Apologize and keep helping with the order.',
        );
        this.sendOpenAi({ type: 'response.create' });
        return;
      }
      this.deps.log(`[${this.id}] transfiriendo a ${target}`);
      await this.deps.commands.transfer(this.id, {
        to: target,
        from: this.call.to,
        timeoutSecs: 30,
        targetLegClientState: encodeClientState({ transferOf: this.id }),
      });
    } catch (error) {
      this.deps.error(`[${this.id}] ${(error as Error).message}`);
    }
  }

  /** A los 2 minutos sin ningún platillo, pide el pedido con amabilidad o invita a llamar después. */
  private nudgeIfNoOrder() {
    if (this.ended || this.deps.conversation.hasItems) return;
    if (this.responding) {
      this.nudgeTimer = setTimeout(() => this.nudgeIfNoOrder(), 3_000);
      return;
    }
    // La despedida la dice el sistema tal cual (no depende del modelo) y se cuelga 2.5 s después de
    // que termine de sonar. Si el cliente habla en ese momento, no se cuelga y la plática sigue.
    this.deps.log(`[${this.id}] 2 minutos sin pedido: despedida cordial`);
    this.after = 'hangup';
    this.farewellPlaying = true;
    this.sendOpenAi({
      type: 'response.create',
      response: {
        instructions: `Say exactly this, warmly, and nothing else: "${NO_ORDER_FAREWELL}"`,
        tool_choice: 'none',
      },
    });
  }

  private addSystemNote(text: string) {
    this.sendOpenAi({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'system',
        content: [{ type: 'input_text', text }],
      },
    });
  }

  private sendOpenAi(event: Json) {
    if (this.openai?.readyState === WebSocket.OPEN) {
      this.openai.send(JSON.stringify(event));
    }
  }

  private sendTelnyx(event: Json) {
    if (this.telnyx.readyState === WebSocket.OPEN) {
      this.telnyx.send(JSON.stringify({ ...event, stream_id: this.streamId }));
    }
  }
}
