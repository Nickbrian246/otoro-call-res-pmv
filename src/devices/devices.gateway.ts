import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { DEV_CHAT_PATH, pathOf } from '../voice/dev-chat.server';
import { REALTIME_WS_PATH } from '../voice/realtime/realtime.gateway';
import { CustomersService } from '../customers/customers.service';
import { OrderEvents } from '../orders/order-events';
import { forTablet } from '../orders/order-alert';
import { PrintJobsService } from '../orders/print-jobs.service';
import { bearerOf } from './device-auth.guard';
import type { DeviceSession } from './device.entities';
import { DevicesAuthService } from './devices-auth.service';
import { MissedCallsService } from '../reports/missed-calls.service';
import type { OrderEvent } from '../orders/order-events';

export const DEVICES_WS_PATH = '/devices/ws';
const HEARTBEAT_MS = 25_000;

/**
 * WebSocket para la tableta y el teléfono que imprime: avisa al instante de pedidos nuevos, pedidos cerrados
 * y tickets por imprimir. Al conectarse recibe un "hello" con los pedidos y tickets pendientes, así no se pierde
 * nada si se cayó el Wi-Fi.
 *
 * Mensajes del servidor: hello | order.created | order.updated | print.job (todos JSON, con "type").
 * Sesión: header Authorization: Bearer <token de la tableta> (o ?token= si la plataforma no deja poner headers).
 * Una tableta revocada se desconecta en su siguiente reconexión.
 */
@Injectable()
export class DevicesGateway
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(DevicesGateway.name);
  private wss?: WebSocketServer;
  private heartbeat?: NodeJS.Timeout;
  private unsubscribe?: () => void;
  private readonly alive = new WeakSet<WebSocket>();
  /** Sesión (y sucursal) de cada conexión. */
  private readonly devices = new WeakMap<WebSocket, DeviceSession>();

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly auth: DevicesAuthService,
    private readonly events: OrderEvents,
    private readonly printJobs: PrintJobsService,
    private readonly customers: CustomersService,
    private readonly missed: MissedCallsService,
  ) {}

  onApplicationBootstrap() {
    // noServer: varias rutas de WebSocket comparten el servidor HTTP (con `server` cada una rechazaría las ajenas).
    const wss = (this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: 16 * 1024,
    }));
    (this.adapterHost.httpAdapter.getHttpServer() as Server).on(
      'upgrade',
      (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const path = pathOf(req);
        if (path === DEV_CHAT_PATH) return; // lo atiende el chat de prueba
        if (path === REALTIME_WS_PATH) return; // audio de llamadas en tiempo real
        if (path !== DEVICES_WS_PATH) return socket.destroy();
        void this.auth.authenticate(bearerOf(req)).then(
          (device) => {
            if (!device) {
              socket.write(
                'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n',
              );
              return socket.destroy();
            }
            wss.handleUpgrade(req, socket, head, (ws) => {
              this.devices.set(ws, device);
              wss.emit('connection', ws, req);
            });
          },
          () => socket.destroy(),
        );
      },
    );
    this.wss.on('connection', (ws) => void this.onConnection(ws));
    this.unsubscribe = this.events.subscribe((event) => this.broadcast(event));
    this.heartbeat = setInterval(() => this.ping(), HEARTBEAT_MS);
    this.logger.log(`WebSocket de dispositivos en ${DEVICES_WS_PATH}`);
  }

  onApplicationShutdown() {
    clearInterval(this.heartbeat);
    this.unsubscribe?.();
    this.wss?.close();
  }

  private async onConnection(ws: WebSocket) {
    this.alive.add(ws);
    ws.on('pong', () => this.alive.add(ws));
    ws.on('error', (e) => this.logger.warn(e.message));
    const device = this.devices.get(ws);
    if (!device) return ws.close();
    try {
      const [orders, printJobs, missedCalls] = await Promise.all([
        this.customers.listOrders('pending', 100, device.locationId),
        this.printJobs.list(device.locationId, 'pending', 100),
        this.missed.list(device.locationId).catch(() => []),
      ]);
      this.send(ws, {
        type: 'hello',
        device: { id: device.id, name: device.name },
        locationId: device.locationId,
        orders: orders.map(forTablet),
        printJobs,
        missedCalls,
      });
    } catch (e) {
      this.logger.error(`hello: ${(e as Error).message}`);
    }
  }

  /** Cada tableta solo recibe lo de su sucursal. */
  private broadcast(event: OrderEvent) {
    if (event.type === 'device.revoked') {
      // Cierre 4401: la app entiende que debe volver a iniciar sesión (y su siguiente intento recibe 401).
      for (const ws of this.wss?.clients ?? []) {
        if (this.devices.get(ws)?.id === event.deviceId) {
          ws.close(4401, 'revoked');
        }
      }
      return;
    }
    const locationId =
      event.type === 'print.job'
        ? event.job.locationId
        : event.type === 'missed.call'
          ? event.call.locationId
          : event.order.locationId;
    for (const ws of this.wss?.clients ?? []) {
      if (this.devices.get(ws)?.locationId === locationId)
        this.send(
          ws,
          event.type === 'order.created' || event.type === 'order.updated'
            ? { ...event, order: forTablet(event.order) }
            : event,
        );
    }
  }

  private send(ws: WebSocket, message: object) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }

  /** Corta conexiones muertas (la tableta se durmió sin cerrar): sin pong desde el ping anterior. */
  private ping() {
    for (const ws of this.wss?.clients ?? []) {
      if (!this.alive.has(ws)) {
        ws.terminate();
        continue;
      }
      this.alive.delete(ws);
      ws.ping();
    }
  }
}
