import { VadGateway } from './vad.gateway';
import { vadFor } from './vad';
import { parseSuppressionConfig } from './suppression-config';
import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiService } from '../ai/ai.service';
import { withLocation } from './with-location';
import type { VoiceLanguageConfig } from '../config/env';
import { closedMessage } from '../locations/hours';
import type { Location } from '../locations/location.entity';
import { LocationsService } from '../locations/locations.service';
import { ManagersService } from '../managers/managers.service';
import { decodeClientState, encodeClientState } from '../telnyx/client-state';
import { TelnyxClient } from '../telnyx/telnyx.client';
import {
  CallSession,
  EXPERIMENT_REPLY_DELAY_MS,
  EXPERIMENT_THINKING_ACK_MS,
  TransferLegState,
} from './call-session';
import { experimentFor } from './experiment';
import { RealtimeGateway } from './realtime/realtime.gateway';
import { ReportsService } from '../reports/reports.service';
import { MissedCallsService } from '../reports/missed-calls.service';
import { keytermsFor } from './keyterms-for';
import { audioSummary, type CallQualityLeg } from './audio-summary';
import { recordingActive, recordingSeconds } from './call-recording';

/** Webhook de Telnyx Call Control (solo los campos que usamos). */
export interface TelnyxEvent {
  data?: {
    id?: string;
    event_type?: string;
    payload?: {
      call_control_id?: string;
      direction?: 'incoming' | 'outgoing';
      from?: string;
      to?: string;
      client_state?: string;
      transcription_data?: { transcript?: string; is_final?: boolean };
      /** call.cost */
      total_cost?: string;
      billed_duration_secs?: number;
      /** call.machine.detection.ended / call.machine.premium.detection.ended */
      result?: string;
      /** call.hangup */
      hangup_cause?: string;
      hangup_source?: string;
      call_quality_stats?: {
        inbound?: CallQualityLeg;
        outbound?: CallQualityLeg;
      };
      /** call.initiated: encabezados SIP (p. ej. Diversion cuando la llamada viene desviada). */
      sip_headers?: { name?: string; value?: string }[];
      /** call.recording.saved / call.recording.error (las URLs de descarga no se leen ni se registran). */
      recording_id?: string;
      recording_started_at?: string;
      recording_ended_at?: string;
      channels?: string;
      reason?: string;
      error?: string;
    };
  };
}

/** Marca que ponemos al contestar para reconocer las llamadas que atiende la IA. */
interface AnsweredState {
  otoro: 'ai';
}

/** Cuántos ids de webhook recordamos para ignorar reintentos duplicados de Telnyx. */
const SEEN_EVENTS_LIMIT = 2_000;

/**
 * Recibe los webhooks de Telnyx y los reparte a la sesión de cada llamada.
 * Las sesiones viven en memoria: con varias instancias del servidor, todas las llamadas
 * de un número deben llegar a la misma (o hay que mover este estado a Redis).
 */
@Injectable()
export class CallSessionsService implements OnApplicationShutdown {
  private readonly logger = new Logger('Call');
  private readonly sessions = new Map<string, CallSession>();
  private readonly seen = new Set<string>();

  constructor(
    private readonly telnyx: TelnyxClient,
    private readonly ai: AiService,
    private readonly managers: ManagersService,
    private readonly config: ConfigService,
    private readonly locations: LocationsService,
    private readonly realtime: RealtimeGateway,
    private readonly reports: ReportsService,
    private readonly missed: MissedCallsService,
    private readonly vad: VadGateway,
  ) {}

  /** Llamadas fuera de horario: solo se les dice este mensaje y se cuelga. */
  private readonly closedCalls = new Map<string, string>();

  /** Transcripciones recibidas por llamada (para detectar llamadas en las que no llegó la voz del cliente). */
  private readonly transcripts = new Map<
    string,
    { total: number; finals: number }
  >();
  /** Número desde el que vino desviada la llamada (encabezado Diversion), para el resumen al colgar. */
  private readonly divertedFrom = new Map<string, string>();
  /** Llamadas que se graban (call id → sucursal), hasta que llega call.recording.saved / error. */
  private readonly recorded = new Map<string, string>();

  get activeCalls(): number {
    return this.sessions.size;
  }

  async handle(event: TelnyxEvent): Promise<void> {
    const data = event.data;
    const payload = data?.payload;
    const id = payload?.call_control_id;
    if (!data?.event_type || !payload || !id) return;
    if (data.id) {
      if (this.seen.has(data.id)) return;
      this.seen.add(data.id);
      if (this.seen.size > SEEN_EVENTS_LIMIT) {
        const oldest = this.seen.values().next();
        if (!oldest.done) this.seen.delete(oldest.value);
      }
    }

    const transferLeg = decodeClientState<TransferLegState>(
      payload.client_state,
    );

    switch (data.event_type) {
      case 'call.cost': {
        // Costo de Telnyx al terminar cada pierna; la del gerente se suma a la llamada original.
        const callId = transferLeg?.transferOf || id;
        this.logger.log(
          `[${callId}] costo Telnyx: $${payload.total_cost ?? '?'} (${payload.billed_duration_secs ?? '?'} s)`,
        );
        this.reports.callCost(
          callId,
          payload.total_cost,
          payload.billed_duration_secs,
        );
        return;
      }

      case 'call.initiated':
        // Solo contestamos las llamadas que entran; la pierna saliente del gerente no.
        if (payload.direction !== 'incoming') return;
        {
          // La sucursal sale del número marcado; si no se encuentra, contesta la principal.
          const location = await this.locations
            .forCalledNumber(payload.to ?? '')
            .catch(() => this.locations.main());
          this.locationOf.set(id, location.name);
          this.logger.log(
            `${this.tag(id)} llamada de ${payload.from} a ${payload.to ?? '?'} (sucursal ${location.name})`,
          );
          this.reports.callStarted(id, location.id, payload.from ?? '');
          const diversion = (payload.sip_headers ?? []).find(
            (h) => h.name?.toLowerCase() === 'diversion',
          )?.value;
          if (diversion) {
            const m = /sip:(\+?\d+)@([^:;>]+)/.exec(diversion);
            const via = m
              ? `${m[1]} (gateway ${m[2]})`
              : diversion.slice(0, 80);
            this.divertedFrom.set(id, via);
            this.logger.log(`${this.tag(id)} entró desviada desde ${via}`);
          }
          // Fuera de horario no se enciende la IA: se contesta, se dice la disculpa con el horario y se cuelga.
          const closed = closedMessage(
            location.hours,
            this.ai.spokenName(location),
          );
          if (closed) {
            this.logger.log(
              `${this.tag(id)} fuera de horario: mensaje y se cuelga`,
            );
            this.closedCalls.set(id, closed);
            await this.telnyx.answer(
              id,
              encodeClientState({ otoro: 'ai' } satisfies AnsweredState),
            );
            return;
          }
          const classicTest = (
            this.config.get<string[]>('classicTestCallers') ?? []
          ).includes((payload.from ?? '').replace(/[^\d+]/g, ''));
          if (classicTest) {
            this.logger.log(
              `${this.tag(id)} número de prueba: modo por partes (Deepgram + modelo de texto + voz)`,
            );
          }
          // Volvió a marcar (ver CallbackMark): tras fallar con la IA, directo al gerente (si hay uno); tras un
          // gerente que no contestó, a la IA. Se alternan, nunca dos veces seguidas al gerente.
          // Vale para los dos motores de voz (en producción corre el "classic").
          const route = await this.missed
            .consumeCallback(location.id, payload.from ?? '')
            .catch(() => null);
          const callback = route === 'manager';
          if (callback) {
            this.reports.callDirectToManager(id);
            this.logger.log(
              `${this.tag(id)} volvió a marcar tras una llamada sin pedido: directo al gerente`,
            );
          } else if (route === 'ai')
            this.logger.log(
              `${this.tag(id)} volvió a marcar tras una transferencia no contestada: entra a la IA`,
            );
          if (this.realtime.enabled && !classicTest) {
            // Voz en tiempo real: el audio va por WebSocket a OpenAI Realtime (ver realtime/).
            const streamUrl = this.realtime.register(
              {
                callControlId: id,
                from: payload.from ?? '',
                to: payload.to ?? '',
              },
              location,
              { directToManager: callback },
            );
            await this.telnyx.answerWithStream(
              id,
              streamUrl,
              encodeClientState({ otoro: 'ai' } satisfies AnsweredState),
            );
            return;
          }
          // Grabación temporal: se decide al entrar la llamada (CALL_RECORDING_UNTIL); se apaga sola.
          const recording = this.config.get<{ until: string; notice: string }>(
            'callRecording',
          );
          const record = recordingActive(recording?.until);
          if (record) {
            this.recorded.set(id, location.name);
            if (this.recorded.size > 500) {
              const oldest = this.recorded.keys().next();
              if (!oldest.done) this.recorded.delete(oldest.value);
            }
          }
          const deps = this.sessionDeps(location, payload.from ?? '', id);
          this.sessions.set(
            id,
            new CallSession(
              {
                callControlId: id,
                from: payload.from ?? '',
                to: payload.to ?? '',
              },
              {
                ...deps,
                directToManager: callback,
                recording: record,
                // Aviso de grabación (CALL_RECORDING_NOTICE): se dice antes del saludo, en la misma frase.
                ...(record && recording?.notice
                  ? { greeting: `${recording.notice} ${deps.greeting}` }
                  : {}),
              },
            ),
          );
        }
        // Detección de voz por audio (CALL_VAD / CALL_VAD_CALLERS): se contesta con una copia del audio del
        // cliente para saber si sigue vocalizando (vad.ts). Si no, como siempre.
        if (
          this.sessions.has(id) &&
          this.vad.available &&
          vadFor(payload.from ?? '')
        ) {
          const url = this.vad.register(id, (talking) =>
            this.sessions.get(id)?.onCallerVoice(talking),
          );
          this.logger.log(
            `${this.tag(id)} detección de voz por audio activada`,
          );
          await this.telnyx.answerWithListenStream(
            id,
            url,
            encodeClientState({ otoro: 'ai' } satisfies AnsweredState),
          );
          return;
        }
        await this.telnyx.answer(
          id,
          encodeClientState({ otoro: 'ai' } satisfies AnsweredState),
        );
        return;

      case 'call.answered': {
        // Contestó el gerente (pierna de la transferencia): hasta aquí la llamada cuenta como transferida.
        if (transferLeg?.transferOf) {
          // Con detección de contestadora, cuenta como transferida hasta saber que contestó una persona.
          if (this.config.get<string>('transferAmd') === 'disabled')
            this.reports.callTransferred(transferLeg.transferOf);
          this.sessions
            .get(transferLeg.transferOf)
            ?.onTransferAnswered(transferLeg.attempt);
          return;
        }
        const closed = this.closedCalls.get(id);
        if (closed) {
          const voice = this.config.getOrThrow<VoiceLanguageConfig>('voice.en');
          await this.telnyx.speak(id, closed, {
            voice: voice.ttsVoice,
            language: voice.ttsLanguage,
          });
          // Respaldo: si no llega call.speak.ended, se cuelga cuando el mensaje ya debió terminar
          // (unas 2.5 palabras por segundo, más 3 s de margen).
          const ms = (closed.split(/\s+/).length / 2.5 + 3) * 1000;
          setTimeout(() => void this.hangupClosed(id, 'tiempo'), ms).unref?.();
          return;
        }
        // Grabación: se pide sin esperar la respuesta (no suma latencia al saludo). Si falla, la llamada sigue.
        if (this.recorded.has(id) && this.sessions.has(id)) {
          this.telnyx
            .startRecording(id)
            .then(() =>
              this.logger.log(`${this.tag(id)} grabando (mp3, 2 canales)`),
            )
            .catch((error: Error) => {
              this.recorded.delete(id);
              this.logger.warn(
                `${this.tag(id)} no se pudo iniciar la grabación: ${error.message}`,
              );
            });
        }
        this.sessions.get(id)?.onAnswered();
        return;
      }

      case 'call.recording.saved': {
        // Solo datos para encontrarla en Telnyx: nunca la URL de descarga (y no se hace pública).
        const where = this.recorded.get(id) ?? this.locationOf.get(id);
        this.recorded.delete(id);
        const secs = recordingSeconds(
          payload.recording_started_at,
          payload.recording_ended_at,
        );
        this.logger.log(
          `${withLocation(`[${id}]`, where)} grabación guardada: recording_id=${payload.recording_id ?? '?'} sucursal=${where ?? '?'} duración=${secs ?? '?'} s canales=${payload.channels ?? '?'}`,
        );
        return;
      }

      case 'call.recording.error': {
        const where = this.recorded.get(id) ?? this.locationOf.get(id);
        this.recorded.delete(id);
        this.logger.warn(
          `${withLocation(`[${id}]`, where)} error de grabación: ${payload.reason ?? payload.error ?? 'sin detalle'}${payload.recording_id ? ` (recording_id=${payload.recording_id})` : ''}`,
        );
        return;
      }

      case 'call.transcription': {
        const t = payload.transcription_data;
        const count = this.transcripts.get(id) ?? { total: 0, finals: 0 };
        count.total++;
        if (t?.is_final ?? true) count.finals++;
        this.transcripts.set(id, count);
        this.sessions
          .get(id)
          ?.onTranscript(t?.transcript ?? '', t?.is_final ?? true);
        return;
      }

      case 'call.speak.started':
        this.sessions.get(id)?.onSpeakStarted();
        return;

      case 'call.speak.ended':
        if (this.closedCalls.has(id)) {
          await this.hangupClosed(id, 'fin del mensaje');
          return;
        }
        this.sessions.get(id)?.onSpeakEnded();
        return;

      case 'call.machine.detection.ended':
      case 'call.machine.premium.detection.ended': {
        // Detección de contestadora en la pierna del gerente.
        if (!transferLeg?.transferOf) return;
        const result = payload.result ?? 'not_sure';
        this.logger.log(
          `[${transferLeg.transferOf}] detección en la transferencia: ${result}`,
        );
        const machine = this.sessions
          .get(transferLeg.transferOf)
          ?.onTransferMachineResult(result, transferLeg.attempt);
        if (machine === false && result !== 'machine')
          this.reports.callTransferred(transferLeg.transferOf);
        if (machine)
          await this.telnyx
            .hangup(id)
            .catch((error: Error) =>
              this.logger.warn(
                `[${transferLeg.transferOf}] no se pudo colgar la contestadora: ${error.message}`,
              ),
            );
        return;
      }

      case 'call.bridged':
        // Llega al empezar a timbrar, no al contestar (ver CallSession.onBridged).
        this.sessions.get(id)?.onBridged();
        return;

      case 'call.hangup':
        this.closedCalls.delete(id);
        this.realtime.end(id);
        this.vad.end(id);
        // Antes de callEnded (que lee las banderas): llamada de solo preguntas, sin marca de "volvió a marcar".
        if (!transferLeg?.transferOf && this.sessions.get(id)?.questionsOnly)
          this.reports.callQuestionsOnly(id);
        if (!transferLeg?.transferOf) this.reports.callEnded(id);
        if (transferLeg?.transferOf) {
          // Colgó la pierna del gerente: si nunca se conectó, la sesión retoma la llamada.
          this.sessions
            .get(transferLeg.transferOf)
            ?.onTransferFailed(
              `no contestó (${payload.hangup_cause ?? 'sin causa'})`,
              transferLeg.attempt,
            );
          return;
        }
        {
          const session = this.sessions.get(id);
          const { line, noVoice } = audioSummary(
            payload.call_quality_stats,
            this.transcripts.get(id) ?? { total: 0, finals: 0 },
            session?.listened ?? false,
          );
          if (session || payload.call_quality_stats)
            this.logger.log(`${this.tag(id)} ${line}`);
          if (noVoice)
            this.logger.warn(
              `${this.tag(id)} SIN VOZ DEL CLIENTE: llegó su audio a Telnyx pero no hubo ninguna transcripción${this.divertedFrom.has(id) ? ` (desviada desde ${this.divertedFrom.get(id)})` : ''}`,
            );
          this.transcripts.delete(id);
          this.divertedFrom.delete(id);
        }
        this.sessions.get(id)?.dispose();
        if (this.sessions.delete(id))
          this.logger.log(
            `${this.tag(id)} llamada terminada (colgó: ${payload.hangup_source ?? '?'}, ${payload.hangup_cause ?? '?'})`,
          );
        this.locationOf.delete(id);
        return;

      default:
        return;
    }
  }

  /** Missed Orders: guarda lo que dijeron el cliente y la IA (vienen en el log como "[id] cliente: …"). */
  /** Sucursal de cada llamada en curso, para ponerla en los logs. */
  private readonly locationOf = new Map<string, string>();

  /** "[Leeds · v3:…]" (o "[v3:…]" si todavía no se sabe la sucursal). */
  private tag(id: string): string {
    return withLocation(`[${id}]`, this.locationOf.get(id));
  }

  private noteLine(message: string): void {
    const m = /^\[([^\]]+)\] (cliente|asistente): ([\s\S]+)$/.exec(message);
    if (m)
      this.missed.noteLine(m[1], m[2] === 'cliente' ? 'customer' : 'ai', m[3]);
  }

  /** Cuelga una llamada fuera de horario (una sola vez). */
  private async hangupClosed(id: string, why: string): Promise<void> {
    if (!this.closedCalls.delete(id)) return;
    this.logger.log(`${this.tag(id)} fuera de horario: se cuelga (${why})`);
    await this.telnyx
      .hangup(id)
      .catch((e: Error) =>
        this.logger.error(`${this.tag(id)} no se pudo colgar: ${e.message}`),
      );
  }

  onApplicationShutdown() {
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
  }

  private sessionDeps(location: Location, from = '', callId = '') {
    // Prueba por sucursal (28 dic.): solo Tuscaloosa (id 5) salvo que CALL_EXPERIMENT_LOCATIONS diga otra cosa.
    const experiment = experimentFor(location.id);
    return {
      experiment,
      ...(experiment ? { thinkingAckMs: EXPERIMENT_THINKING_ACK_MS } : {}),
      commands: this.telnyx,
      startConversation: (call) => this.ai.startConversation(call, location),
      greeting: this.ai.greeting(location),
      guardSpeechEnd: true,
      noiseSuppressionConfig: parseSuppressionConfig(
        process.env.NOISE_SUPPRESSION_CONFIG,
      ),
      // NOISE_SUPPRESSION_ENGINE=off la apaga; sin variable se usa Krisp (Nick, 18 dic).
      noiseSuppression:
        (process.env.NOISE_SUPPRESSION_ENGINE ?? 'Krisp').trim() === 'off'
          ? undefined
          : (process.env.NOISE_SUPPRESSION_ENGINE ?? 'Krisp').trim(),
      voice: {
        en: this.config.getOrThrow<VoiceLanguageConfig>('voice.en'),
        es: this.config.getOrThrow<VoiceLanguageConfig>('voice.es'),
      },
      stt: {
        engine: this.config.getOrThrow<string>('telnyx.sttEngine'),
        model: this.config.get<string>('telnyx.sttModel') ?? '',
        utteranceEndMs: this.config.get<number>('telnyx.sttUtteranceEndMs'),
        // Una vez Telnyx dejó de mandar transcripciones con keyterms (llamadas sordas): por eso solo
        // con TELNYX_STT_KEYTERMS=true (todos) o para los números de TELNYX_STT_KEYTERMS_CALLERS (prueba).
        ...(keytermsFor(from, process.env, location.id)
          ? { keyterms: () => this.ai.menuKeyterms(location) }
          : {}),
      },
      // Con Deepgram Flux el fin de frase lo detecta el modelo (más preciso): basta una espera corta.
      replyDelayMs: experiment
        ? EXPERIMENT_REPLY_DELAY_MS
        : process.env.CALL_REPLY_DELAY_MS === undefined &&
            (this.config.get<string>('telnyx.sttModel') ?? '').includes('flux')
          ? 300
          : (this.config.get<number>('callReplyDelayMs') ?? 1_000),
      silenceMs: this.config.get<number>('callSilenceMs') ?? 3_800,
      pauseMs: this.config.get<number>('callPauseMs') ?? 1_300,
      transferTarget: async () =>
        (await this.managers.transferTarget(location.id))?.phone ?? null,
      onTransferUnanswered: () => this.reports.callTransferUnanswered(callId),
      ...(this.config.get<string>('transferAmd') === 'disabled'
        ? {}
        : {
            transferAmd:
              this.config.get<'detect' | 'premium'>('transferAmd') ?? 'detect',
          }),
      // Cada línea de la llamada lleva la sucursal: "[Leeds · v3:…] cliente: …".
      log: (message) => {
        this.logger.log(withLocation(message, location.name));
        this.noteLine(message);
      },
      error: (message) =>
        this.logger.error(withLocation(message, location.name)),
    } satisfies ConstructorParameters<typeof CallSession>[1];
  }
}
