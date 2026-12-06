import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { AiService } from '../ai/ai.service';
import { Conversation } from '../ai/conversation';
import { LocationsService } from '../locations/locations.service';
import { ManagersService } from '../managers/managers.service';

export const DEV_CHAT_PATH = '/dev/chat';

export const pathOf = (req: IncomingMessage) =>
  new URL(req.url ?? '/', 'http://x').pathname;

type DevMessage =
  | { type: 'setup'; from?: string; to?: string }
  | { type: 'prompt'; voicePrompt: string };

/**
 * Chat por texto con la misma IA de las llamadas, para probar sin teléfono (npm run simulate).
 * Solo existe fuera de producción.
 */
@Injectable()
export class DevChatServer
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(DevChatServer.name);
  private wss?: WebSocketServer;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly ai: AiService,
    private readonly managers: ManagersService,
    private readonly config: ConfigService,
    private readonly locations: LocationsService,
  ) {}

  onApplicationBootstrap() {
    if (this.config.get<boolean>('isProduction')) return;
    // noServer + filtro por ruta: así convive con el WebSocket de dispositivos en el mismo servidor HTTP.
    const wss = (this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: 64 * 1024,
    }));
    wss.on('connection', (ws) => this.handle(ws));
    (this.adapterHost.httpAdapter.getHttpServer() as Server).on(
      'upgrade',
      (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (pathOf(req) !== DEV_CHAT_PATH) return;
        wss.handleUpgrade(req, socket, head, (ws) =>
          wss.emit('connection', ws, req),
        );
      },
    );
    this.logger.log(`Chat de prueba en ws://localhost${DEV_CHAT_PATH}`);
  }

  onApplicationShutdown() {
    this.wss?.close();
  }

  private handle(ws: WebSocket) {
    let conversation: Conversation | undefined;
    let queue: Promise<void> = Promise.resolve();
    const send = (message: object) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };

    ws.on('message', (raw) => {
      let message: DevMessage;
      try {
        message = JSON.parse((raw as Buffer).toString('utf8')) as DevMessage;
      } catch {
        return;
      }
      queue = queue
        .then(async () => {
          if (message.type === 'setup') {
            const location = await this.locations.forCalledNumber(
              message.to ?? '',
            );
            conversation = await this.ai.startConversation(
              {
                callId: `DEV${Date.now()}`,
                customerPhone: message.from ?? '+10000000000',
                transferAvailable:
                  (await this.managers.transferTarget(location.id)) !== null,
              },
              location,
            );
            return;
          }
          if (message.type !== 'prompt' || !conversation) return;
          const result = await conversation.reply(
            message.voicePrompt,
            {
              onToken: (token) => send({ type: 'text', token, last: false }),
              onLanguage: (language) => send({ type: 'language', language }),
            },
            new AbortController().signal,
          );
          send({ type: 'text', token: '', last: true });
          if (result.transfer) send({ type: 'transfer' });
          else if (result.endCall) send({ type: 'end' });
        })
        .catch((error) => {
          this.logger.error((error as Error).message);
          send({ type: 'text', token: '[error]', last: true });
        });
    });
  }
}
