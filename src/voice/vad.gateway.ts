import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { randomUUID } from 'crypto';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { REALTIME_WS_PATH } from './realtime/realtime.gateway';
import { CallerVad } from './vad';

type Sink = (talking: boolean) => void;

/**
 * WebSocket por el que Telnyx manda una copia del audio del cliente (solo entrada) para detectar si está
 * hablando (ver vad.ts). Usa la misma ruta pública que la voz en tiempo real (CloudFront → nginx ya la deja
 * pasar), con mode=vad. Cada llamada se registra con un token de un solo uso.
 */
@Injectable()
export class VadGateway
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger('Vad');
  private wss?: WebSocketServer;
  private readonly pending = new Map<string, { token: string; sink: Sink }>();
  private readonly sockets = new Map<string, WebSocket>();

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly config: ConfigService,
  ) {}

  /** La voz en tiempo real ya escucha esta ruta: ahí no se monta (se usa el motor clásico con VAD). */
  private get realtimeOn(): boolean {
    return this.config.get<string>('voiceEngine') === 'realtime';
  }

  get available(): boolean {
    return !this.realtimeOn;
  }

  /** Registra la llamada y devuelve la URL de stream para contestarla con la copia del audio. */
  register(callControlId: string, sink: Sink): string {
    const token = randomUUID();
    this.pending.set(callControlId, { token, sink });
    setTimeout(() => this.pending.delete(callControlId), 60_000).unref?.();
    const base = this.config.getOrThrow<string>('realtime.streamUrl');
    return `${base}?mode=vad&call=${encodeURIComponent(callControlId)}&token=${token}`;
  }

  end(callControlId: string): void {
    this.pending.delete(callControlId);
    this.sockets.get(callControlId)?.close();
    this.sockets.delete(callControlId);
  }

  onApplicationBootstrap() {
    if (!this.available) return;
    const wss = (this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: 256 * 1024,
    }));
    (this.adapterHost.httpAdapter.getHttpServer() as Server).on(
      'upgrade',
      (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const url = new URL(req.url ?? '/', 'http://x');
        if (url.pathname !== REALTIME_WS_PATH) return;
        if (url.searchParams.get('mode') !== 'vad') return;
        const id = url.searchParams.get('call') ?? '';
        const entry = this.pending.get(id);
        if (!entry || entry.token !== url.searchParams.get('token')) {
          socket.write(
            'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n',
          );
          return socket.destroy();
        }
        this.pending.delete(id);
        wss.handleUpgrade(req, socket, head, (ws) =>
          this.onStream(id, ws, entry.sink),
        );
      },
    );
    this.logger.log(
      `Detección de voz por audio lista en ${REALTIME_WS_PATH}?mode=vad`,
    );
  }

  onApplicationShutdown() {
    for (const ws of this.sockets.values()) ws.close();
    this.wss?.close();
  }

  private onStream(id: string, ws: WebSocket, sink: Sink) {
    this.sockets.set(id, ws);
    const vad = new CallerVad(sink);
    let frames = 0;
    ws.on('message', (raw: Buffer) => {
      let msg: { event?: string; media?: { payload?: string; track?: string } };
      try {
        msg = JSON.parse(raw.toString()) as typeof msg;
      } catch {
        return;
      }
      if (msg.event === 'media' && msg.media?.payload) {
        if (msg.media.track && msg.media.track !== 'inbound') return;
        frames++;
        vad.feedBase64(msg.media.payload);
      } else if (msg.event === 'stop') {
        this.end(id);
      }
    });
    ws.on('close', () => {
      this.logger.log(
        `[${id}] audio para detección de voz cerrado (${frames} paquetes)`,
      );
      this.sockets.delete(id);
    });
    ws.on('error', (e) => this.logger.warn(`[${id}] ${e.message}`));
  }
}
