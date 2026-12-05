import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { AiService } from '../ai/ai.service';
import { CallLanguage, Conversation } from '../ai/conversation';
import { ConfigService } from '@nestjs/config';
import { TwilioSignature } from './twilio-signature';

export const RELAY_PATH = '/voice/relay';

const APOLOGY: Record<CallLanguage, string> = {
  en: 'Sorry, I had a technical problem. Could you say that again, please?',
  es: 'Disculpe, tuve un problema técnico. ¿Me puede repetir lo que dijo, por favor?',
};

/** Mensajes que Twilio ConversationRelay envía por el WebSocket. */
type RelayMessage =
  | { type: 'setup'; callSid: string; from: string; to: string }
  | { type: 'prompt'; voicePrompt: string; last: boolean }
  | { type: 'interrupt'; utteranceUntilInterrupt: string }
  | { type: 'dtmf'; digit: string }
  | { type: 'error'; description: string };

/**
 * Servidor WebSocket para Twilio ConversationRelay.
 * Twilio manda lo que dijo el cliente como texto y nosotros devolvemos texto en streaming.
 */
@Injectable()
export class RelayServer
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(RelayServer.name);
  private wss?: WebSocketServer;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly ai: AiService,
    private readonly signature: TwilioSignature,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    this.wss = new WebSocketServer({
      server: this.adapterHost.httpAdapter.getHttpServer() as Server,
      path: RELAY_PATH,
      maxPayload: 64 * 1024,
      verifyClient: ({ req }: { req: IncomingMessage }) =>
        this.signature.isValidWebSocket(
          req.headers['x-twilio-signature'] as string | undefined,
          req.url ?? RELAY_PATH,
        ),
    });
    this.wss.on('connection', (ws) => this.handleCall(ws));
    this.logger.log(`ConversationRelay WebSocket en ${RELAY_PATH}`);
  }

  onApplicationShutdown() {
    this.wss?.close();
  }

  private handleCall(ws: WebSocket) {
    let callSid = 'sin-setup';
    let conversation: Conversation | undefined;
    let current: AbortController | undefined;
    let hangupTimer: NodeJS.Timeout | undefined;
    // Cola: los mensajes se procesan en orden para que el historial nunca se mezcle.
    let queue: Promise<void> = Promise.resolve();

    const send = (message: object) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };
    const say = (token: string, last = false) =>
      send({ type: 'text', token, last });
    // Cambia reconocimiento de voz (STT) y voz (TTS) de Twilio al idioma que pidió el cliente.
    const switchLanguage = (language: CallLanguage) => {
      const code = this.config.getOrThrow<string>(
        language === 'es' ? 'voice.spanishLanguage' : 'voice.language',
      );
      this.logger.log(`[${callSid}] idioma → ${code}`);
      send({
        type: 'language',
        ttsLanguage: code,
        transcriptionLanguage: code,
      });
    };
    const enqueue = (task: () => Promise<void> | void) => {
      queue = queue.then(task).catch((error) => {
        this.logger.error(`[${callSid}] ${(error as Error).message}`);
      });
    };

    const handlePrompt = async (text: string) => {
      if (!conversation) return;
      this.logger.log(`[${callSid}] cliente: ${text}`);
      const controller = (current = new AbortController());
      try {
        const result = await conversation.reply(
          text,
          { onToken: say, onLanguage: switchLanguage },
          controller.signal,
        );
        say('', true);
        this.logger.log(`[${callSid}] asistente: ${result.spoken}`);
        if (result.endCall) {
          // ConversationRelay no documenta si "end" espera al audio pendiente,
          // así que damos tiempo a que termine la despedida antes de colgar.
          const ms = Math.min(15_000, 1_500 + result.spoken.length * 75);
          hangupTimer = setTimeout(() => send({ type: 'end' }), ms);
        }
      } catch (error) {
        if (controller.signal.aborted) return; // el cliente interrumpió: no es un error
        this.logger.error(`[${callSid}] OpenAI: ${(error as Error).message}`);
        say(APOLOGY[conversation.language], true);
      }
    };

    ws.on('message', (raw) => {
      let message: RelayMessage;
      try {
        message = JSON.parse((raw as Buffer).toString('utf8')) as RelayMessage;
      } catch {
        return;
      }

      switch (message.type) {
        case 'setup': {
          const { callSid: sid, from } = message;
          callSid = sid;
          this.logger.log(`[${callSid}] llamada de ${from}`);
          enqueue(async () => {
            conversation = await this.ai.startConversation({
              callSid: sid,
              customerPhone: from,
            });
          });
          break;
        }
        case 'prompt': {
          if (!message.last || !message.voicePrompt?.trim()) break;
          clearTimeout(hangupTimer);
          current?.abort();
          const text = message.voicePrompt;
          enqueue(() => handlePrompt(text));
          break;
        }
        case 'interrupt': {
          current?.abort();
          const heard = message.utteranceUntilInterrupt;
          enqueue(() => conversation?.noteInterruption(heard));
          break;
        }
        case 'error':
          this.logger.error(`[${callSid}] Twilio: ${message.description}`);
          break;
        default:
          break;
      }
    });

    ws.on('close', () => {
      clearTimeout(hangupTimer);
      current?.abort();
      this.logger.log(`[${callSid}] llamada terminada`);
    });
    ws.on('error', (error) =>
      this.logger.error(`[${callSid}] ${error.message}`),
    );
  }
}
