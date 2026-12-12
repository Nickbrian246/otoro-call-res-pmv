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
import { AiService } from '../../ai/ai.service';
import type { Location } from '../../locations/location.entity';
import { ManagersService } from '../../managers/managers.service';
import { TelnyxClient } from '../../telnyx/telnyx.client';
import { RealtimeBridge, RealtimeCall } from './realtime-bridge';

export const REALTIME_WS_PATH = '/realtime/stream';

/** Llamada contestada que espera que Telnyx abra su WebSocket de audio. */
interface Pending {
  call: RealtimeCall;
  location: Location;
  token: string;
  directToManager: boolean;
}

/** Lo que oye quien vuelve a marcar tras una llamada sin pedido, antes de pasar con el gerente. */
export const CALLBACK_GREETING =
  "Thanks for calling back! One moment, I'll connect you with a manager.";

/**
 * WebSocket al que Telnyx manda el audio de cada llamada en modo tiempo real (VOICE_ENGINE=realtime).
 * Cada llamada se registra al contestarla con un token de un solo uso que va en la URL del stream.
 */
@Injectable()
export class RealtimeGateway
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger('Realtime');
  private wss?: WebSocketServer;
  private readonly pending = new Map<string, Pending>();
  private readonly bridges = new Map<string, RealtimeBridge>();

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly config: ConfigService,
    private readonly ai: AiService,
    private readonly telnyx: TelnyxClient,
    private readonly managers: ManagersService,
  ) {}

  get enabled(): boolean {
    return this.config.get<string>('voiceEngine') === 'realtime';
  }

  /** Registra la llamada y devuelve la URL de stream para contestarla. */
  register(
    call: RealtimeCall,
    location: Location,
    opts: { directToManager?: boolean } = {},
  ): string {
    const token = randomUUID();
    this.pending.set(call.callControlId, {
      call,
      location,
      token,
      directToManager: !!opts.directToManager,
    });
    // Si Telnyx nunca abre el stream, no se queda en memoria.
    setTimeout(() => this.pending.delete(call.callControlId), 60_000);
    const base = this.config.getOrThrow<string>('realtime.streamUrl');
    return `${base}?call=${encodeURIComponent(call.callControlId)}&token=${token}`;
  }

  end(callControlId: string): void {
    this.pending.delete(callControlId);
    this.bridges.get(callControlId)?.close();
    this.bridges.delete(callControlId);
  }

  onApplicationBootstrap() {
    if (!this.enabled) return;
    const wss = (this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: 256 * 1024,
    }));
    (this.adapterHost.httpAdapter.getHttpServer() as Server).on(
      'upgrade',
      (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const url = new URL(req.url ?? '/', 'http://x');
        if (url.pathname !== REALTIME_WS_PATH) return;
        const id = url.searchParams.get('call') ?? '';
        const entry = this.pending.get(id);
        if (!entry || entry.token !== url.searchParams.get('token')) {
          socket.write(
            'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n',
          );
          return socket.destroy();
        }
        this.pending.delete(id);
        wss.handleUpgrade(req, socket, head, (ws) => this.onStream(ws, entry));
      },
    );
    this.logger.log(`Voz en tiempo real activa: stream en ${REALTIME_WS_PATH}`);
  }

  onApplicationShutdown() {
    for (const bridge of this.bridges.values()) bridge.close();
    this.wss?.close();
  }

  private onStream(ws: WebSocket, entry: Pending) {
    const id = entry.call.callControlId;
    let bridge: RealtimeBridge | undefined;
    ws.on('message', (raw: Buffer) => {
      let msg: {
        event?: string;
        stream_id?: string;
        media?: { payload?: string; track?: string };
        mark?: { name?: string };
      };
      try {
        msg = JSON.parse(raw.toString()) as typeof msg;
      } catch {
        return;
      }
      if (msg.event === 'start' && !bridge) {
        void this.startBridge(ws, entry, msg.stream_id ?? '').then((b) => {
          bridge = b;
        });
      } else if (msg.event === 'media' && msg.media?.payload) {
        if (msg.media.track && msg.media.track !== 'inbound') return;
        bridge?.onCallerAudio(msg.media.payload);
      } else if (msg.event === 'mark' && msg.mark?.name) {
        bridge?.onMark(msg.mark.name);
      } else if (msg.event === 'stop') {
        this.end(id);
      }
    });
    ws.on('close', () => this.end(id));
    ws.on('error', (e) => this.logger.warn(`[${id}] ${e.message}`));
  }

  private async startBridge(ws: WebSocket, entry: Pending, streamId: string) {
    const { call, location } = entry;
    const transferAvailable =
      (await this.managers.transferTarget(location.id).catch(() => null)) !==
      null;
    // Sin gerente disponible, la llamada sigue normal con la IA.
    const directToManager = entry.directToManager && transferAvailable;
    const conversation = await this.ai.startConversation(
      {
        callId: call.callControlId,
        customerPhone: call.from,
        transferAvailable,
      },
      location,
    );
    const bridge = new RealtimeBridge(call, ws, {
      config: {
        apiKey: this.config.get<string>('openai.apiKey') ?? '',
        model: this.config.getOrThrow<string>('realtime.model'),
        voice: this.config.getOrThrow<string>('realtime.voice'),
        reasoningEffort:
          this.config.get<string>('realtime.reasoningEffort') ?? 'medium',
        speed: this.config.get<number>('realtime.speed') ?? 0.95,
      },
      commands: this.telnyx,
      conversation,
      greeting: directToManager
        ? CALLBACK_GREETING
        : this.ai.greeting(location),
      directToManager,
      menuTerms: await this.ai.menuKeyterms(location.id).catch(() => []),
      transferTarget: async () =>
        (await this.managers.transferTarget(location.id))?.phone ?? null,
      log: (m) => this.logger.log(m),
      error: (m) => this.logger.error(m),
    });
    this.bridges.set(call.callControlId, bridge);
    bridge.start(streamId);
    this.logger.log(`[${call.callControlId}] voz en tiempo real iniciada`);
    return bridge;
  }
}
