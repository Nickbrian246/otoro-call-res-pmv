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
/**
 * Guardián: si el cliente termina de hablar y la IA no suena en este tiempo, se le pide contestar;
 * si a la segunda tampoco, la llamada pasa al gerente (o, sin gerente, se insiste una vez más).
 */
const GUARDIAN_SILENCE_MS = 9_000;

/** Espera tras terminar de hablar antes de colgar o transferir (si el cliente habla, se cancela). */
const AFTER_SPEECH_GRACE_MS = 2_500;
/** Si la marca de Telnyx no llega, margen extra sobre lo calculado (el audio empieza a sonar con retraso). */
const FALLBACK_EXTRA_MS = 3_000;
/**
 * Llamadas sin pedido (el ticket sigue vacío), por etapas:
 *  - 3:30  FLEXIBLE: se despide amablemente y cuelga (espera a que la IA termine su frase). Si el cliente
 *          de verdad habla, se calla y la plática sigue.
 *  - 5:00  INVIOLABLE: interrumpe lo que se esté diciendo, se despide y cuelga, aunque el cliente siga hablando.
 * (La de 2:00 se quitó el 2026-12-08: solo quedan 3:30 y 5:00.)
 */
const NO_ORDER_STAGES = [
  {
    atMs: 210_000,
    kind: 'final',
    text: {
      en: "It sounds like you're still deciding, and that's totally fine! Please give us a call back whenever you're ready, and we'll be happy to take your order. Thank you for calling, have a great day!",
      es: 'Parece que todavía lo está pensando, ¡y está muy bien! Llámenos de nuevo cuando guste y con gusto tomamos su pedido. ¡Gracias por llamar, que tenga un buen día!',
    },
  },
  {
    atMs: 300_000,
    kind: 'forced',
    text: {
      en: "I'm so sorry, I can't stay on the line any longer. Please think about what you'd like and give us a call back. Thank you, and have a great day!",
      es: 'Disculpe, no puedo quedarme más tiempo en la línea. Piense qué le gustaría pedir y vuelva a llamarnos. ¡Gracias, que tenga un buen día!',
    },
  },
] as const;
type FarewellKind = (typeof NO_ORDER_STAGES)[number]['kind'];
/** Respaldo de la etapa de 5 minutos: si por lo que sea no colgó, se cuelga aquí. */
const FORCED_HANGUP_MS = 330_000;
/** Tras confirmar o pedir colgar, se cuelga a más tardar en este tiempo (aunque algo falle). */
const CLOSING_HANGUP_MS = 25_000;
/** Duración máxima de una llamada (por si queda abierta sola). */
const MAX_CALL_MS = 8 * 60_000;
/** Lo que se espera a que llegue la transcripción del "sí" antes de confirmar. */
const TRANSCRIPT_WAIT_MS = 1_000;

/** La IA se está despidiendo ("Have a great day!", "Bye!", "call us back when you're ready"). */
export function isGoodbye(said: string): boolean {
  return /\b(bye|goodbye|have a (great|good|nice|wonderful|lovely) (day|night|evening|one)|see you|take care|call (us )?back|talk to you (soon|later)|adi[oó]s|hasta luego|que tengas? (un )?(buen|excelente) d[ií]a|gracias, buen d[ií]a|vuelv(es|a) a llamar|ll[aá]m(a|e)nos)\b/i.test(
    said,
  );
}

export interface RealtimeConfig {
  apiKey: string;
  model: string;
  voice: string;
  /** low | medium | high (vacío: el del modelo). */
  reasoningEffort?: string;
  /** Velocidad de la voz (0.25–1.5; 1 = normal). */
  speed?: number;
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
  /** Volvió a marcar tras una llamada sin pedido: después del saludo se transfiere al gerente. */
  directToManager?: boolean;
  /** Nombres del menú: ayudan a la transcripción a escribir bien los platillos (y los "sí"). */
  menuTerms?: string[];
  transferTarget: () => Promise<string | null>;
  log: (message: string) => void;
  error: (message: string) => void;
  /** Para pruebas: abre la conexión con OpenAI. */
  connect?: (url: string, headers: Record<string, string>) => WebSocket;
}

type Json = Record<string, unknown>;
type ToolRun = {
  endCall: boolean;
  transfer: boolean;
  ok: boolean;
  name: string;
  changedOrder: boolean;
};

/** Tools que solo anotan: si salen bien y la IA ya contestó en la misma respuesta, no hace falta otra. */
const QUICK_TOOLS = new Set([
  'get_order',
  'set_order_item',
  'remove_order_item',
  'set_customer_name',
  'note_allergy',
  'remove_allergy',
]);
/** La IA dijo un total (para corregirlo si el pedido cambió en esa misma respuesta). */
function mentionsTotal(said: string): boolean {
  return /\b(your|the|new) total\b|before tax|\bdollars?\b|antes de impuestos|\bsu total\b|d[oó]lares/i.test(
    said,
  );
}

export class RealtimeBridge {
  private openai?: WebSocket;
  private streamId = '';
  private ended = false;
  /** Guardián de silencio (ver GUARDIAN_SILENCE_MS). */
  private guardianTimer?: NodeJS.Timeout;
  private guardianStrikes = 0;
  /** Bytes de audio enviados en la respuesta actual y cuándo empezó a sonar (para saber cuándo termina). */
  private responseAudioBytes = 0;
  private responseAudioStart = 0;
  /**
   * Último mensaje de voz de la IA (item de OpenAI) y cuánto audio suyo se mandó: si el cliente la interrumpe,
   * se recorta en OpenAI a lo que de verdad alcanzó a sonar, así el modelo no cree que el cliente oyó todo.
   */
  private spokenItemId = '';
  private spokenItemStart = 0;
  private spokenItemBytes = 0;
  private after?: 'hangup' | 'transfer';
  /** Se pidió transferir al gerente: las despedidas por tiempo ya no aplican. */
  private transferring = false;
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
  private stageTimers: NodeJS.Timeout[] = [];
  private retryTimer?: NodeJS.Timeout;
  /**
   * Despedida por tiempo sin pedido en curso: mientras suena, un ruido no la corta y lo que diga el cliente
   * no genera respuesta. Solo en la de 3:30 ('final') el cliente puede retomar la plática.
   */
  private farewell: FarewellKind | null = null;
  private replyAfterCancel = false;
  /** Tools que pidió la respuesta en curso: se contesta una sola vez, cuando todas terminan. */
  private toolRuns: Promise<ToolRun>[] = [];
  /** El modelo colgó sin despedirse: al terminar su respuesta se le pide una despedida corta. */
  private needGoodbye = false;
  /**
   * Cierre: el pedido ya se confirmó o se pidió colgar. Desde aquí la IA ya no contesta ni se interrumpe por
   * lo que se oiga (el ruido de la línea cancelaba el colgado): dice la despedida y se cuelga.
   */
  private closing = false;
  private closingSaid = false;
  /** Lo que la IA dijo en la respuesta en curso: la lectura del pedido cuenta hasta que la respuesta termina bien. */
  private responseSaid = '';
  /** Cuándo empezó cada turno del cliente (item_id → hora) y cuándo empezó la respuesta en curso. */
  private turnStartedAt = new Map<string, number>();
  private responseStartedAt = 0;
  /** Número de orden de cada mensaje de OpenAI: ordena eventos que llegan en el mismo milisegundo. */
  private seq = 0;
  /** Cuándo empezó la respuesta con la última lectura del pedido: un turno anterior no es la respuesta a ella. */
  private readBackStartedAt = 0;
  /** Hora en que termina de sonar la última lectura del pedido: si el cliente la interrumpe antes, no cuenta. */
  private readBackEndsAt = 0;
  /** Está sonando el saludo: no se corta por lo que diga el cliente. */
  private greeting = true;
  private heardDuringGreeting = false;
  private greetingTimer?: NodeJS.Timeout;
  /** Despedida de 5:00 en espera de que termine de cancelarse la respuesta anterior. */
  private pendingForced?: string;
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
    if (this.greeting) {
      this.endGreeting();
      return;
    }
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
    // Pedido sin confirmar al terminar la llamada (se cortó, colgó el cliente o se llegó al máximo):
    // queda en el log para no perderlo sin rastro.
    const open = this.deps.conversation.openOrderSummary;
    if (open) {
      this.deps.error(
        `[${this.id}] llamada terminada con pedido SIN confirmar (${this.call.from}): ${open}`,
      );
    }
    clearTimeout(this.afterTimer);
    this.stageTimers.forEach(clearTimeout);
    clearTimeout(this.retryTimer);
    clearTimeout(this.maxTimer);
    clearTimeout(this.guardianTimer);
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
            // 'high': contesta en cuanto el cliente termina (la espera la pone el propio modelo, no nosotros).
            // Durante el saludo no contesta ni se interrumpe sola (un "hello?" al contestar lo cortaba);
            // al terminar de sonar el saludo se activa (endGreeting).
            turn_detection: {
              type: 'semantic_vad',
              eagerness: 'high',
              create_response: false,
              interrupt_response: false,
            },
            // Reduce el ruido de fondo de la línea (tele, cocina): menos turnos falsos y transcripciones en otros idiomas.
            noise_reduction: { type: 'near_field' },
            // Transcripción de lo que dice el cliente: para exigir un "sí" real antes de confirmar.
            transcription: {
              model: 'gpt-4o-mini-transcribe',
              ...(this.deps.menuTerms?.length
                ? {
                    prompt:
                      `Phone order at a restaurant. Menu: ${this.deps.menuTerms.join(', ')}.`.slice(
                        0,
                        1000,
                      ),
                  }
                : {}),
            },
          },
          output: {
            format: { type: 'audio/pcmu' },
            voice: this.deps.config.voice,
          },
        },
      },
    });
    // El razonamiento va en su propio session.update: si OpenAI lo rechazara, no se pierde la configuración de arriba.
    if (this.deps.config.reasoningEffort) {
      this.sendOpenAi({
        type: 'session.update',
        session: {
          type: 'realtime',
          reasoning: { effort: this.deps.config.reasoningEffort },
        },
      });
    }
    // La velocidad de la voz también va aparte, por la misma razón.
    const speed = this.deps.config.speed;
    if (speed && speed !== 1) {
      this.sendOpenAi({
        type: 'session.update',
        session: { type: 'realtime', audio: { output: { speed } } },
      });
    }
    this.addSystemNote(c.callState);
    this.stageTimers = NO_ORDER_STAGES.map((stage) =>
      setTimeout(
        () => this.noOrderStage(stage.kind, stage.text),
        stage.atMs,
      ).unref(),
    );
    this.stageTimers.push(
      setTimeout(() => {
        if (this.ended || this.deps.conversation.hasItems || this.transferring)
          return;
        this.deps.log(`[${this.id}] 5:30 sin pedido: se cuelga (respaldo)`);
        void this.deps.commands.hangup(this.id).catch(() => undefined);
      }, FORCED_HANGUP_MS).unref(),
    );
    this.maxTimer = setTimeout(() => {
      const open = this.deps.conversation.openOrderSummary;
      this.deps.log(
        `[${this.id}] duración máxima: se cuelga${open ? ` (pedido SIN confirmar de ${this.call.from}: ${open})` : ''}`,
      );
      void this.deps.commands.hangup(this.id).catch(() => undefined);
    }, MAX_CALL_MS).unref();
    // El saludo, tal cual.
    // Sin contexto (input vacío) y sin tools: solo dice el saludo tal cual. Con el contexto a veces
    // agregaba algo antes ("Hi there, let me jump right in…").
    this.sendOpenAi({
      type: 'response.create',
      response: {
        instructions: `You are answering the phone. Say exactly these words, with nothing before or after them, then stop: "${this.deps.greeting}"`,
        input: [],
        tool_choice: 'none',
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
    const seq = ++this.seq;
    switch (event.type) {
      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        const delta = event.delta as string;
        if (!delta) return;
        if (!this.responseAudioBytes) this.responseAudioStart = Date.now();
        // La IA ya suena: el guardián se apaga.
        clearTimeout(this.guardianTimer);
        this.guardianStrikes = 0;
        const bytes = Math.floor((delta.length * 3) / 4);
        this.responseAudioBytes += bytes;
        const itemId = typeof event.item_id === 'string' ? event.item_id : '';
        if (itemId && itemId !== this.spokenItemId) {
          this.spokenItemId = itemId;
          this.spokenItemStart = Date.now();
          this.spokenItemBytes = 0;
        }
        this.spokenItemBytes += bytes;
        this.sendTelnyx({ event: 'media', media: { payload: delta } });
        return;
      }

      case 'response.created':
        this.responding = true;
        this.responseSaid = '';
        this.responseStartedAt = seq;
        // Empieza a hablar otra vez: el colgado se vuelve a contar al terminar esta respuesta.
        clearTimeout(this.afterTimer);
        this.pendingMark = '';
        return;

      case 'input_audio_buffer.speech_started':
        // El cliente vuelve a hablar: el guardián espera a que termine.
        clearTimeout(this.guardianTimer);
        // El turno cuenta desde que el cliente EMPIEZA a hablar (no desde que termina).
        if (typeof event.item_id === 'string') {
          this.turnStartedAt.set(event.item_id, seq);
        }
        // Durante el saludo no se corta: el cliente suele decir "hello?" al contestar.
        if (this.greeting) return;
        // Durante la despedida de los 3:30 no se corta por un ruido: se decide con la transcripción.
        if (this.farewell) return;
        // Ya se está despidiendo para colgar: no se corta ni se cancela el colgado.
        if (this.closing) return;
        // El cliente habla: se calla al instante (barge-in) y no se cuelga.
        // Si interrumpe la lectura del pedido mucho antes de que termine (más de 3 s), no la oyó completa:
        // esa lectura no cuenta. Un "sí" o "mm-hmm" al final no la anula.
        if (this.readBackEndsAt && Date.now() < this.readBackEndsAt - 3_000) {
          this.deps.conversation.cancelReadBack();
          this.pushStateIfChanged();
        }
        this.readBackEndsAt = 0;
        this.truncateSpoken();
        this.sendTelnyx({ event: 'clear' });
        if (this.responding) this.sendOpenAi({ type: 'response.cancel' });
        this.responseAudioBytes = 0;
        // Si habla encima, no se cuelga; pero una transferencia al gerente ya pedida sigue en pie.
        if (this.after === 'hangup') {
          this.after = undefined;
          clearTimeout(this.afterTimer);
        }
        return;

      case 'input_audio_buffer.committed':
        this.pendingTranscripts++;
        if (!this.greeting) this.armGuardian();
        if (this.greeting) this.heardDuringGreeting = true;
        if (
          typeof event.item_id === 'string' &&
          !this.turnStartedAt.has(event.item_id)
        ) {
          this.turnStartedAt.set(event.item_id, seq);
        }
        return;

      case 'conversation.item.input_audio_transcription.completed': {
        this.pendingTranscripts = Math.max(0, this.pendingTranscripts - 1);
        const said = ((event.transcript as string) ?? '').trim();
        const itemId = event.item_id as string | undefined;
        const turnAt = itemId ? this.turnStartedAt.get(itemId) : undefined;
        if (itemId) this.turnStartedAt.delete(itemId);
        // Turno que el cliente dijo ANTES de que empezara la lectura (su transcripción llegó tarde):
        // no es la respuesta a "Does that sound right?".
        const beforeReadBack =
          turnAt !== undefined && turnAt < this.readBackStartedAt;
        if (said) {
          this.deps.log(`[${this.id}] cliente: ${said}`);
          this.deps.conversation.noteCallerTurn(said, beforeReadBack);
          const usual = this.deps.conversation.usualOrderNoteFor?.(said);
          if (usual) this.addSystemNote(usual);
          // El modelo ve el estado (y la lista para cerrar) actualizado también tras turnos sin tools,
          // p. ej. después del "sí" a la lectura del pedido.
          this.pushStateIfChanged();
          if (this.farewell === 'final') {
            // Contestó de verdad a la despedida de 3:30: se calla, no se cuelga y la plática sigue.
            // (La de 5:00 no se detiene: se termina y se cuelga.)
            this.sendTelnyx({ event: 'clear' });
            if (this.responding) this.sendOpenAi({ type: 'response.cancel' });
            this.farewell = null;
            this.after = undefined;
            clearTimeout(this.afterTimer);
            this.setAutoReply(true);
            // Se le contesta lo que dijo (si aún se estaba cancelando la despedida, al terminar de cancelarse).
            if (this.responding) this.replyAfterCancel = true;
            else this.sendOpenAi({ type: 'response.create' });
          }
        }
        return;
      }

      case 'conversation.item.input_audio_transcription.failed':
        this.pendingTranscripts = Math.max(0, this.pendingTranscripts - 1);
        if (typeof event.item_id === 'string') {
          this.turnStartedAt.delete(event.item_id);
        }
        return;

      case 'response.function_call_arguments.done':
        // Está trabajando (tools): el guardián vuelve a contar desde aquí.
        if (this.guardianTimer) this.armGuardian();
        this.toolRuns.push(
          this.runTool(
            event.name as string,
            event.arguments as string,
            event.call_id as string,
          ),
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
    const versionBefore = c.orderVersion;
    const { result, endCall, transfer } = await c.executeTool(name, args);
    const changedOrder = c.orderVersion !== versionBefore;
    this.sendOpenAi({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(result),
      },
    });
    if (
      endCall ||
      (name === 'confirm_order' && (result as { ok?: boolean }).ok === true)
    ) {
      this.startClosing();
    }
    if (endCall) {
      this.after = 'hangup';
      // Colgó sin decir nada en esta respuesta: primero se despide.
      if (!this.responseAudioBytes) this.needGoodbye = true;
    } else if (transfer) {
      this.after = 'transfer';
      this.transferring = true;
    }
    // Pedido confirmado: tras la despedida se cuelga solo (aunque el modelo olvide end_call),
    // salvo que el cliente siga hablando.
    else if (
      name === 'confirm_order' &&
      (result as { ok?: boolean }).ok === true
    ) {
      this.after = 'hangup';
    }
    return {
      endCall,
      transfer,
      ok: (result as { ok?: boolean }).ok === true,
      name,
      changedOrder,
    };
  }

  /**
   * Cuando la respuesta pidió tools (a veces varias a la vez), se espera a que terminen todas y se pide
   * UNA sola respuesta nueva. Pedir una por tool choca ("already has an active response") y el modelo
   * repite lo que ya hizo.
   */
  private async afterTools(
    runs: Promise<ToolRun>[],
    cancelled: boolean,
    answered = false,
    alreadySaid = '',
  ) {
    const done = await Promise.all(runs);
    if (this.ended) return;
    this.addSystemNote(this.deps.conversation.callState);
    // Pedido confirmado y todavía no se dijo el cierre (número de pedido): se dice tal cual y se cuelga,
    // sin esperar a que el modelo lo decida (si la respuesta se canceló por ruido, nadie lo decía).
    if (
      done.some((d) => d.name === 'confirm_order' && d.ok) &&
      !this.closingSaid
    ) {
      this.closingSaid = true;
      this.after = 'hangup';
      this.sendForcedFarewell(this.deps.conversation.closingLine);
      return;
    }
    // Tras colgar o transferir no se pide otra respuesta: la despedida ya se dijo (o la pide scheduleAfter).
    if (done.some((d) => d.endCall || d.transfer)) return;
    if (cancelled && !this.replyAfterCancel) return;
    this.replyAfterCancel = false;
    // Ya contestó ("Perfect, anything else?") junto con anotar y todo salió bien: no se pide otra
    // respuesta (si no, repite "anything else?"). Igual que el modo clásico.
    if (answered && done.every((d) => d.ok && QUICK_TOOLS.has(d.name))) return;
    if (this.responding) return;
    // Ya dijo algo en esta misma respuesta ("Okay, let me check that"): la que sigue no lo repite ni anuncia
    // nada, solo dice lo nuevo (si no, se oía "let me check… okay, I added it").
    const said = alreadySaid.trim();
    if (said) {
      this.addSystemNote(
        `You just told the caller: "${said.slice(0, 300)}". Don't repeat it, don't say you added or checked anything, and don't announce anything. Say only what is still needed (the answer, or just "anything else?"), in one short sentence.`,
      );
    }
    this.sendOpenAi({ type: 'response.create' });
  }

  private onResponseDone(event: Json) {
    this.responding = false;
    const response = event.response as { status?: string } | undefined;
    const cancelled = response?.status === 'cancelled';
    const runs = this.toolRuns.splice(0);
    const said = this.responseSaid;
    const startedAt = this.responseStartedAt;
    this.responseSaid = '';
    if (this.pendingForced) {
      const text = this.pendingForced;
      this.pendingForced = undefined;
      this.responseAudioBytes = 0;
      void this.forcedAfterCancel(text, runs);
      return;
    }
    if (cancelled) {
      this.responseAudioBytes = 0;
      if (runs.length) {
        // Si en lo cancelado se pidió el gerente, se transfiere ya (no se espera otra respuesta).
        void this.afterTools(runs, true).then(() => {
          if (this.after === 'transfer') this.scheduleAfter(false, 0);
        });
        return;
      }
      if (this.replyAfterCancel) {
        this.replyAfterCancel = false;
        this.sendOpenAi({ type: 'response.create' });
      }
      return;
    }
    const hadAudio = this.responseAudioBytes > 0;
    // Respaldo por si Telnyx no regresa la marca: lo que falta por sonar según los bytes enviados.
    const audioMs = (this.responseAudioBytes / PCMU_BYTES_PER_SECOND) * 1000;
    const remaining = Math.max(
      0,
      this.responseAudioStart + audioMs - Date.now(),
    );
    const endsAt = Date.now() + remaining;
    if (this.greeting && !hadAudio) this.endGreeting();
    if (this.greeting) {
      // Respaldo por si no llega la marca de Telnyx: al terminar de sonar el saludo.
      clearTimeout(this.greetingTimer);
      this.greetingTimer = setTimeout(
        () => this.endGreeting(),
        remaining + 500,
      );
      this.greetingTimer.unref?.();
    }
    this.responseAudioBytes = 0;
    if (hadAudio) {
      this.pendingMark = `r${++this.markCount}`;
      this.sendTelnyx({ event: 'mark', mark: { name: this.pendingMark } });
    }
    if (!runs.length) {
      this.applyReadBack(said, endsAt, startedAt);
      this.scheduleAfter(hadAudio, remaining);
      return;
    }
    // Con tools: se espera a que terminen para saber si de verdad cambiaron el pedido.
    void Promise.all(runs).then((done) => {
      const changedOrder = done.some((d) => d.changedOrder);
      // Un total dicho en la misma respuesta que un cambio real puede ser el anterior: no cuenta como
      // lectura y se le pide a la IA que diga el total nuevo.
      const stale = changedOrder && mentionsTotal(said);
      if (!changedOrder) this.applyReadBack(said, endsAt, startedAt);
      if (stale && !this.ended) {
        this.addSystemNote(
          'The total you just said may be outdated because the order changed in that same reply. Tell the caller the correct total before tax from the call state and ask "Does that sound right?".',
        );
      }
      // Ya contestó con una pregunta ("Perfect, anything else?") junto con solo anotar: no se pide otra
      // respuesta (si no, repite). Si solo dijo algo como "let me check", sí se pide.
      // El cierre ya se dijo en esta misma respuesta (con el número de pedido): no se repite.
      const number = this.deps.conversation.orderNumberSaid;
      if (number && said.includes(String(number))) this.closingSaid = true;
      const answered =
        hadAudio &&
        !stale &&
        /\?\s*$/.test(said.trim()) &&
        done.every((d) => d.ok && QUICK_TOOLS.has(d.name));
      return this.afterTools(runs, false, answered, hadAudio ? said : '').then(
        () => this.scheduleAfter(hadAudio, remaining),
      );
    });
  }

  /** Registra la lectura del pedido (si lo fue) y cuándo termina de sonar. */
  private applyReadBack(said: string, endsAt: number, startedAt: number) {
    if (!said.trim()) return;
    if (this.deps.conversation.noteReadBack(said)) {
      this.readBackEndsAt = endsAt;
      this.readBackStartedAt = startedAt;
      this.pushStateIfChanged();
    }
  }

  /** 5:00: la respuesta anterior ya se canceló. Si mientras tanto se pidió algo o un gerente, ya no aplica. */
  private async forcedAfterCancel(text: string, runs: Promise<ToolRun>[]) {
    const done = await Promise.all(runs);
    if (this.ended) return;
    if (
      this.deps.conversation.hasItems ||
      this.transferring ||
      done.some((d) => d.transfer)
    ) {
      this.deps.log(
        `[${this.id}] 5:00 sin efecto: ya hay pedido o transferencia`,
      );
      this.farewell = null;
      if (this.after === 'hangup') this.after = undefined;
      this.setAutoReply(true);
      if (runs.length) this.addSystemNote(this.deps.conversation.callState);
      // Se pidió un gerente: se transfiere ya (lo que decía se canceló, no hay audio que esperar).
      if (this.after === 'transfer') void this.runAfter();
      else this.sendOpenAi({ type: 'response.create' });
      return;
    }
    this.sendForcedFarewell(text);
  }

  /** Programa el colgado/transferencia tras la respuesta que acaba de terminar. */
  private scheduleAfter(hadAudio: boolean, remaining: number) {
    if (this.ended || this.responding) return;
    if (this.after && !hadAudio && this.needGoodbye) {
      this.needGoodbye = false;
      this.sendOpenAi({
        type: 'response.create',
        response: {
          instructions:
            'Say a short, warm goodbye in the caller\'s language (in Spanish, use "usted"): thank the caller for calling and wish them a great day. Nothing else.',
          tool_choice: 'none',
        },
      });
      return;
    }
    // Transferencia pedida sin decir nada: se transfiere ya (no hay despedida que esperar).
    if (this.after === 'transfer' && !hadAudio) {
      clearTimeout(this.afterTimer);
      this.afterTimer = setTimeout(
        () => void this.runAfter(),
        AFTER_SPEECH_GRACE_MS,
      );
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
   * Si la IA se despidió y el pedido YA SE CONFIRMÓ, se cuelga 2 s después de que termine de sonar la despedida,
   * aunque el modelo no llame end_call. Si el cliente habla, no se cuelga. Con el pedido vacío ya no se cuelga
   * por una frase de despedida (un "call us back" a un cliente molesto cortaba la llamada): ahí solo cuelgan
   * las despedidas de 3:30 y 5:00, o end_call si el cliente quiere terminar.
   */
  private onAssistantSaid(said: string) {
    if (said.trim()) this.deps.log(`[${this.id}] asistente: ${said.trim()}`);
    const c = this.deps.conversation;
    // La lectura del pedido se evalúa al terminar la respuesta (ver onResponseDone).
    if (this.responding) this.responseSaid += ` ${said}`;
    else
      this.applyReadBack(said, Date.now(), this.responseStartedAt || this.seq);
    if (!isGoodbye(said) || !c.isConfirmed) return;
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
        this.transferring = false;
        this.addSystemNote(
          'The transfer failed: no manager answered. Apologize and keep helping with the order. Never promise a callback.',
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
      if (action === 'transfer') this.transferring = false;
      this.deps.error(`[${this.id}] ${(error as Error).message}`);
    }
  }

  /** Una etapa de "llamada sin pedido" (ver NO_ORDER_STAGES). */
  private noOrderStage(
    kind: FarewellKind,
    texts: { readonly en: string; readonly es: string },
  ) {
    clearTimeout(this.retryTimer);
    // Si ya se pidió transferir al gerente, las despedidas por tiempo no deben colgar ni pisar la transferencia.
    if (this.ended || this.deps.conversation.hasItems || this.transferring)
      return;
    // Una etapa más fuerte reemplaza a la anterior; una igual o más suave no hace nada.
    const rank = { final: 1, forced: 2 } as const;
    if (this.farewell && rank[this.farewell] >= rank[kind]) return;
    if (this.responding) {
      if (kind !== 'forced') {
        // Se espera a que la IA termine su frase.
        this.retryTimer = setTimeout(
          () => this.noOrderStage(kind, texts),
          1_000,
        );
        return;
      }
      // 5 minutos: se interrumpe lo que se esté diciendo y, en cuanto termine de cancelarse, se despide.
      this.sendOpenAi({ type: 'response.cancel' });
      this.sendTelnyx({ event: 'clear' });
      this.responseAudioBytes = 0;
      this.deps.log(`[${this.id}] sin pedido, despedida por tiempo (${kind})`);
      this.farewell = kind;
      this.after = 'hangup';
      this.replyAfterCancel = false;
      this.setAutoReply(false);
      this.pendingForced =
        this.deps.conversation.language === 'es' ? texts.es : texts.en;
      return;
    }
    this.deps.log(`[${this.id}] sin pedido, despedida por tiempo (${kind})`);
    this.farewell = kind;
    this.after = 'hangup';
    // Mientras se despide, lo que diga el cliente no genera respuesta ni la interrumpe.
    this.setAutoReply(false);
    const text = this.deps.conversation.language === 'es' ? texts.es : texts.en;
    this.sendForcedFarewell(text);
  }

  /** Desde aquí solo queda despedirse y colgar: no contesta a lo que se oiga y hay un colgado de respaldo. */
  private startClosing() {
    if (this.closing) return;
    this.closing = true;
    this.setAutoReply(false);
    setTimeout(() => {
      if (this.ended) return;
      this.deps.log(`[${this.id}] cierre: se cuelga (respaldo)`);
      void this.deps.commands.hangup(this.id).catch(() => undefined);
    }, CLOSING_HANGUP_MS).unref?.();
  }

  /** Pide decir tal cual una despedida por tiempo. */
  private sendForcedFarewell(text: string) {
    this.sendOpenAi({
      type: 'response.create',
      response: {
        instructions: `Say exactly this, warmly, and nothing else: "${text}"`,
        tool_choice: 'none',
      },
    });
  }

  /** Terminó de sonar el saludo: ya contesta y se puede interrumpir. Si el cliente habló encima, se le contesta. */
  private endGreeting() {
    if (!this.greeting || this.ended) return;
    this.greeting = false;
    clearTimeout(this.greetingTimer);
    this.setAutoReply(true);
    if (this.deps.directToManager && !this.transferring) {
      // Igual que cuando la IA transfiere: si no contesta el gerente, la IA retoma la llamada.
      this.addSystemNote(
        'This caller called back after an earlier call ended without an order. You told them you are transferring them to the manager; the transfer is in progress.',
      );
      this.after = 'transfer';
      this.transferring = true;
      void this.runAfter();
      return;
    }
    if (this.heardDuringGreeting && !this.responding) {
      this.sendOpenAi({ type: 'response.create' });
    }
  }

  /** Activa o apaga que OpenAI conteste solo (y se interrumpa) cuando el cliente termina de hablar. */
  private setAutoReply(on: boolean) {
    this.sendOpenAi({
      type: 'session.update',
      session: {
        type: 'realtime',
        audio: {
          input: {
            turn_detection: {
              type: 'semantic_vad',
              eagerness: 'high',
              create_response: on,
              interrupt_response: on,
            },
          },
        },
      },
    });
  }

  /** El cliente terminó de hablar: si la IA no suena en GUARDIAN_SILENCE_MS, actúa el guardián. */
  private armGuardian() {
    clearTimeout(this.guardianTimer);
    this.guardianTimer = setTimeout(
      () => void this.guardianFire(),
      GUARDIAN_SILENCE_MS,
    );
  }

  private async guardianFire() {
    this.guardianTimer = undefined;
    if (
      this.ended ||
      this.greeting ||
      this.closing ||
      this.farewell ||
      this.transferring ||
      this.after
    ) {
      return;
    }
    this.guardianStrikes += 1;
    if (this.guardianStrikes === 1) {
      this.deps.log(
        `[${this.id}] guardián: la IA no contestó, se le pide contestar`,
      );
      if (this.responding) this.sendOpenAi({ type: 'response.cancel' });
      this.addSystemNote(
        "The caller finished talking and is waiting for you. Answer now in one short sentence; if you didn't understand, ask them to repeat.",
      );
      this.sendOpenAi({ type: 'response.create' });
      this.armGuardian();
      return;
    }
    // Segunda vez sin contestar: la IA no puede seguir esta llamada.
    const target = await this.deps.transferTarget().catch(() => null);
    if (!target || this.ended) {
      this.deps.error(
        `[${this.id}] guardián: la IA sigue sin contestar y no hay gerente disponible`,
      );
      this.sendOpenAi({ type: 'response.create' });
      if (this.guardianStrikes < 3) this.armGuardian();
      return;
    }
    this.deps.error(
      `[${this.id}] guardián: la IA sigue sin contestar, se transfiere al gerente`,
    );
    this.transferring = true;
    if (this.responding) this.sendOpenAi({ type: 'response.cancel' });
    try {
      await this.deps.commands.transfer(this.id, {
        to: target,
        from: this.call.to,
        timeoutSecs: 30,
        targetLegClientState: encodeClientState({ transferOf: this.id }),
      });
    } catch (error) {
      this.transferring = false;
      this.deps.error(`[${this.id}] guardián: ${(error as Error).message}`);
    }
  }

  /** Barge-in: recorta en OpenAI el último mensaje de la IA a lo que alcanzó a sonar (si todavía sonaba). */
  private truncateSpoken() {
    if (!this.spokenItemId) return;
    const totalMs = (this.spokenItemBytes / PCMU_BYTES_PER_SECOND) * 1000;
    const playedMs = Math.max(0, Date.now() - this.spokenItemStart);
    if (playedMs < totalMs - 200) {
      this.sendOpenAi({
        type: 'conversation.item.truncate',
        item_id: this.spokenItemId,
        content_index: 0,
        // OpenAI rechaza un corte más largo que su audio: se deja margen.
        audio_end_ms: Math.floor(Math.min(playedMs, totalMs * 0.9)),
      });
    }
    this.spokenItemId = '';
  }

  private lastStateNote = '';

  private pushStateIfChanged() {
    const state = this.deps.conversation.callState;
    if (state === this.lastStateNote) return;
    this.addSystemNote(state);
  }

  /** Id del último estado de la llamada enviado: se borra al mandar uno nuevo (solo queda el vigente). */
  private lastStateItemId = '';
  private stateCount = 0;

  private addSystemNote(text: string) {
    const isState = text.startsWith('# Call state');
    let id: string | undefined;
    if (isState) {
      this.lastStateNote = text;
      // El estado viejo se borra: el historial no crece con cada cambio (menos costo) y el modelo
      // no puede tomar un total viejo.
      if (this.lastStateItemId) {
        this.sendOpenAi({
          type: 'conversation.item.delete',
          item_id: this.lastStateItemId,
        });
      }
      id = `state_${this.stateCount++}_${Date.now().toString(36)}`.slice(0, 32);
      this.lastStateItemId = id;
    }
    this.sendOpenAi({
      type: 'conversation.item.create',
      item: {
        ...(id ? { id } : {}),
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
