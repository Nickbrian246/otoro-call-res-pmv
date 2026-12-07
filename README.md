# Otoro — toma de pedidos por teléfono con IA (Telnyx Call Control)

Recibe llamadas en un número de Telnyx, conversa con el cliente usando OpenAI y toma su pedido con base en el menú guardado en Postgres. Si el cliente pide hablar con alguien (o se pone difícil), la IA transfiere la llamada a un gerente. Cada orden confirmada se guarda (`phone_orders`) y se imprime en consola.

Nosotros manejamos el menú, la orden y la IA. Telnyx solo pone el oído y la voz: transcribe al cliente (STT) y dice en la llamada el texto que le mandamos (TTS).

## Cómo funciona

```
Cliente ──llamada──▶ Telnyx ──webhooks──▶ POST /telnyx/webhook (NestJS)
                       ▲                     │  call.initiated   → answer
                       │                     │  call.answered    → speak(saludo) + transcription_start
                       │                     │  call.transcription → OpenAI (chat + tools, streaming)
                       └──── comandos ◀──────┘  speak por oración · transfer al gerente · hangup
```

- `src/voice` — webhook de Telnyx, sesión por llamada (`call-session.ts`) y chat de prueba por texto.
- `src/telnyx` — cliente de la API de Call Control y verificación de firma Ed25519 de los webhooks.
- `src/managers` — teléfonos de gerentes (CRUD) a los que se transfiere la llamada.
- `src/ai` — system prompt con las restricciones, definición de tools y el ciclo de conversación por llamada.
- `src/orders` — orden en curso (precios y totales calculados por el servidor) y `OrdersService.submit`.
- `src/menu` — menú por sucursal con caché en memoria y `/admin/menu` para Staff Manager (con histórico de precios). Ejemplo en `db/menu_items.sql`.
- `src/locations` — sucursales: cada una con su menú, sus números de Telnyx, gerentes, pedidos, tickets y tabletas.
- `src/devices` — app de la tableta: inicio de sesión por QR o usuario, pedidos, cola de tickets para imprimir y WebSocket `/devices/ws`.

**Referencia completa de la API:** [`docs/api.md`](docs/api.md). **Plan de la app de la tableta:** [`docs/app-tableta.md`](docs/app-tableta.md). **Pruebas locales con Docker, Staff Manager y el teléfono:** [`docs/pruebas-locales.md`](docs/pruebas-locales.md).

## Arranque

```bash
npm install
npm run db:up        # Postgres 17 + pgvector en localhost:5433
npm run start:dev    # crea las tablas y carga el menú si está vacío
npm run simulate     # en otra terminal: conversa por texto, sin Telnyx (requiere OPENAI_API_KEY)
```

## Credenciales (`.env`)

| Variable | De dónde sale |
| --- | --- |
| `OPENAI_API_KEY` | https://platform.openai.com/api-keys |
| `TELNYX_API_KEY` | Mission Control → API Keys |
| `TELNYX_PUBLIC_KEY` | Mission Control → API Keys → Public Key |
| `TELNYX_VALIDATE_SIGNATURE` | `true` cuando tengas la llave pública (obligatorio en producción) |
| `ADMIN_API_KEY` | Una cadena larga al azar (`openssl rand -hex 32`). La misma se pega en Staff Manager. Protege `/admin/*`, `/managers`, `/orders` y `/customers` |
| `PRINT_TICKET_WIDTH` | `32` para papel de 58 mm, `42`/`48` para 80 mm |
| `DB_*` | Base `otoro_calls` (en producción, en el RDS de Menu Studio) |

Voz, idioma y motor de transcripción tienen valores por defecto; ver `.env.example`.

## Base de datos en producción

En producción no se usa `synchronize`. Para una base nueva:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261206_esquema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261206_menu_otoro_precios.sql
```

Luego, a la sucursal 1 se le ponen sus números de Telnyx (`PATCH /admin/locations/1 {"phoneNumbers":["+1205…"]}`).

## Configurar Telnyx

1. En Mission Control → Voice → Programmable Voice, crea una **Call Control Application** con webhook `POST https://<tu-servidor>/telnyx/webhook` (en local: `ngrok http 3000`).
2. Asigna tu número a esa aplicación (Numbers → tu número → Voice → Call Control Application). Si el número está conectado a un AI Assistant de Telnyx, quítalo de ahí: un número atiende con uno u otro.
3. Agrega al menos un gerente (abajo) para que funcione la transferencia.
4. Llama al número.

## Gerentes (transferencia a un humano)

La IA transfiere la llamada cuando el cliente pide hablar con una persona, está muy molesto o necesita algo que ella no resuelve. Llama al gerente activo con menor `priority`; si no contesta en 30 s, la IA retoma la llamada y se disculpa.

```bash
# Header x-api-key: ADMIN_API_KEY (en desarrollo, sin ADMIN_API_KEY, no se pide)
curl -X POST localhost:3000/managers -H 'Content-Type: application/json' -H "x-api-key: $ADMIN_API_KEY" \
  -d '{"name":"Ana","phone":"(205) 555-0100","priority":0}'
curl localhost:3000/managers -H "x-api-key: $ADMIN_API_KEY"
curl -X PATCH localhost:3000/managers/1 -H 'Content-Type: application/json' -H "x-api-key: $ADMIN_API_KEY" -d '{"active":false}'
curl -X DELETE localhost:3000/managers/1 -H "x-api-key: $ADMIN_API_KEY"
```

`phone` acepta `(205) 555-0100`, `205-555-0100` o `+12055550100` y se guarda en E.164. Campos: `name`, `phone`, `active` (default `true`), `priority` (default `0`).

## Clientes: blacklist, whitelist y "lo de siempre"

Cada pedido se guarda con el teléfono de quien llamó. Al cerrarlo desde la app del restaurante (vía Staff Manager):

- **No vino** (`no_show`) → el número pasa a la **blacklist**: en su siguiente llamada la IA no le toma pedidos y lo invita a pedir en el restaurante (si insiste, puede pasarlo a un gerente).
- **Lo recogió** (`picked_up`) 3 veces sin faltar nunca → **whitelist**: la IA lo trata como cliente frecuente.
- Si una persona pone o quita a un cliente de una lista a mano, las reglas automáticas ya no lo mueven.
- Si alguien pidió lo mismo 2 veces o más (entre sus últimos 10 pedidos), la IA lo saluda por su nombre y le ofrece "lo de siempre".

```bash
# Header x-api-key: ADMIN_API_KEY
curl localhost:3000/orders?status=pending                       # pedidos por cerrar
curl -X PATCH localhost:3000/orders/12 -d '{"status":"picked_up"}'   # picked_up | no_show | cancelled
curl localhost:3000/customers?list=blacklist
curl localhost:3000/customers/%2B12055551234                    # cliente, últimos pedidos y lo que sabe la IA
curl -X PATCH localhost:3000/customers/%2B12055551234 -d '{"list":"none","reason":"Se disculpó"}'
```

## Límites conocidos

- Las sesiones de llamada viven en memoria: corre **un solo proceso**. Para varios procesos (PM2 cluster) o varias instancias, el estado de la llamada tiene que pasar a Redis.
- Telnyx manda la transcripción cuando el cliente termina de hablar; si habla encima de la IA, la siguiente respuesta corta el audio pendiente (`stop: all`).
