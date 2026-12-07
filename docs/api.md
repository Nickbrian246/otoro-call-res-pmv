# API del backend de llamadas (otoro-call-res-pmv)

Hay tres tipos de clientes, y cada uno usa una forma distinta de autenticarse:

| Quién | Autenticación | Rutas |
| --- | --- | --- |
| **Staff Manager** (servidor a servidor, nunca desde el navegador) | Header `x-api-key: <ADMIN_API_KEY>` | `/admin/*`, `/managers`, `/orders`, `/customers` |
| **Tableta / teléfono del restaurante** (app Flutter) | `Authorization: Bearer <token de la tableta>` | `/devices/*` y el WebSocket `/devices/ws` |
| **Telnyx** | Firma Ed25519 del webhook | `POST /telnyx/webhook` |

Además, `x-changed-by: <nombre>` (opcional, solo para Staff Manager, con `encodeURIComponent` si lleva acentos) queda anotado en el histórico de precios.

Los errores siempre llegan como `{ "statusCode": 400, "message": "texto en español", "error": "Bad Request" }`.

---

## Sucursales — `/admin/locations`

Cada sucursal tiene su menú, sus números de Telnyx, sus gerentes, sus pedidos, sus tickets y sus tabletas. Una llamada entra por un número, y de ese número sale la sucursal. Si el número no está en ninguna, contesta la sucursal 1, que es la principal.

| Método | Ruta | Body / query | Respuesta |
| --- | --- | --- | --- |
| GET | `/admin/locations` | | `Location[]` |
| POST | `/admin/locations` | `{ name, phoneNumbers?: ["+1205…"], externalRef?: "<id de la sucursal en Staff Manager>", active? }` | `Location` |
| PATCH | `/admin/locations/:id` | cualquiera de los anteriores | `Location` |

`Location = { id, name, phoneNumbers: string[], externalRef: string|null, active, ticket: TicketSettings|null, createdAt, updatedAt }`

- `name` es lo que dice la IA al contestar ("Otoro Hibachi Hoover, what can I get you?") y lo que sale en el ticket.
- Un mismo número no puede estar en dos sucursales (responde 409).

### Ticket de cocina por sucursal

| Método | Ruta | Body | Respuesta |
| --- | --- | --- | --- |
| PATCH | `/admin/locations/:id` | `{ ticket: TicketSettings \| null }` (`null` = el de siempre) | `Location` |
| POST | `/admin/locations/:id/ticket-preview` | `{ ticket?: TicketSettings }` (sin `ticket`: la guardada) | `{ text, width }` |

`TicketSettings = { header: string[], footer: string[], showPhone, showPrices, showNotes, width: number|null, language: "en"|"es" }`

- `header` / `footer`: hasta 4 renglones de 48 caracteres, centrados (dirección, teléfono, "Thank you!"…).
- `width`: 24–64 caracteres; `null` = `PRINT_TICKET_WIDTH` del servidor.
- Se aplica a los tickets nuevos y a las reimpresiones. La columna la crea el deploy (`db/migrations/repetibles/20261207_ticket_por_sucursal.sql`).

## Menú y precios — `/admin/menu`

| Método | Ruta | Body / query | Respuesta |
| --- | --- | --- | --- |
| GET | `/admin/menu?locationId=1` | `locationId` obligatorio | `{ categories: string[], maxPrice: 500, items: MenuItem[] }` |
| POST | `/admin/menu` | `{ locationId, displayName, price, categoryName, description?, details?, extras?, categoryTemperature?, status? }` | `MenuItem` |
| PATCH | `/admin/menu/:id` | cualquier campo de arriba, menos `locationId` | `MenuItem` |
| GET | `/admin/menu/price-history?locationId=1&itemId=&limit=100` | | `MenuPriceChange[]` (lo más nuevo primero) |

```
MenuItem = { id, locationId, displayName, price, description, details, categoryName,
             categoryTemperature: "hot"|"cold", extras, status: "active"|"inactive" }
categoryName ∈ specials | bowls | sides_appetizers | wings | drinks | sushi | combos | dinners | bento
MenuPriceChange = { id, locationId, menuItemId, itemName, oldPrice|null, newPrice, changedBy, changedAt }
```

- `price` acepta `12`, `12.5`, `"12.50"` o `"$12.50"`. Va de 0 a 500 y admite máximo 2 decimales.
- **Nunca se borra un platillo**: se desactiva con `{ "status": "inactive" }`, y la IA deja de ofrecerlo.
- Cada cambio de precio, y cada alta, queda en `menu_price_changes`.
- La siguiente llamada ya usa el precio nuevo (el caché del menú se limpia en cada cambio).
- El nombre se repite sin problema entre sucursales, pero no dentro de la misma (responde 409).

## Gerentes — `/managers`

Igual que antes, más `locationId` (si es `null` u omitido, el gerente es de todas las sucursales). La transferencia busca el gerente activo de menor `priority`, ya sea de la sucursal de la llamada o de todas.

## Pedidos y clientes — `/orders`, `/customers`

- `GET /orders?status=pending,picked_up&limit=50&locationId=1` (sin `locationId` trae todas las sucursales)
- `PATCH /orders/:id { status: picked_up | no_show | cancelled }`
- `GET /customers?list=blacklist`, `GET /customers/:phone`, `PATCH /customers/:phone { list, reason }`

Los clientes y sus listas (blacklist/whitelist) son **de toda la cadena**, no de cada sucursal.

## Tabletas (administración) — `/admin/devices`

| Método | Ruta | Body / query | Para qué |
| --- | --- | --- | --- |
| POST | `/admin/devices/pair/approve` | `{ code, locationId, approvedBy? }` | El jefe escaneó el QR de la tableta en Staff Manager. `code` es el texto del QR (`otoro-call:pair:XXXXXXXX`) o el código tecleado (`XXXX-XXXX`) |
| GET | `/admin/devices?locationId=` | | Tabletas con sesión (y revocadas) |
| POST | `/admin/devices/:id/revoke` | | La tableta tiene que volver a iniciar sesión |
| GET | `/admin/devices/users?locationId=` | | Usuarios para entrar con usuario y contraseña |
| POST | `/admin/devices/users` | `{ username, password, locationId }` | `username`: 3–60 caracteres (a-z, 0-9, `.` `_` `-`), sin distinguir mayúsculas. `password`: mínimo 8 |
| PATCH | `/admin/devices/users/:id` | `{ password?, active? }` | |

---

## Tableta: iniciar sesión (sin token)

**Por QR**
1. `POST /devices/pair { name: "Tableta cocina" }` → `{ code, display: "ABCD-EFGH", qr: "otoro-call:pair:ABCDEFGH", pollToken, expiresAt }`. La tableta dibuja un QR con el texto de `qr` y muestra `display` grande, por si hay que teclearlo.
2. El jefe escanea el QR con Staff Manager, elige la sucursal, y Staff Manager llama a `POST /admin/devices/pair/approve`.
3. La tableta llama `POST /devices/pair/poll { pollToken }` cada 2–3 s → `{ status: "pending" }` hasta que responde `{ status: "approved", token, device }`. Si responde `{ status: "expired" }`, pide un código nuevo. El código dura 10 minutos y el token se entrega **una sola vez**.

**Por usuario y contraseña**
- `POST /devices/login { username, password, name? }` → `{ token, device }`. Después de 10 intentos fallidos se bloquea 15 minutos (responde 429).

`device = { id, locationId, name, createdVia: "qr"|"login", createdBy, createdAt, lastSeenAt, revokedAt }`

El token no vence. Se guarda en almacenamiento seguro y sirve hasta que lo revoquen o hasta `POST /devices/logout`.

## Tableta: con sesión (`Authorization: Bearer <token>`)

| Método | Ruta | Respuesta |
| --- | --- | --- |
| GET | `/devices/me` | `{ device: { id, name }, location: { id, name } }` |
| POST | `/devices/logout` | 204 |
| GET | `/devices/orders?status=pending&limit=50` | `PhoneOrder[]` de su sucursal, lo más nuevo primero |
| POST | `/devices/orders/:id/status` | `{ status: picked_up \| no_show \| cancelled }` → `{ order, customer }` |
| POST | `/devices/orders/:id/reprint` | `PrintJob` nuevo (`kind: "reprint"`) |
| GET | `/devices/print-jobs?status=pending&limit=50` | `PrintJob[]` de su sucursal, lo más viejo primero |
| POST | `/devices/print-jobs/:id/ack` | `{ status: "printed" }` o `{ status: "failed", error }` → `PrintJob` |

```
PhoneOrder = { id, locationId, callId, customerPhone, customerName, total, status, createdAt, closedAt,
               lines: [{ itemId, name, unitPrice, quantity, notes, subtotal }] }
PrintJob   = { id, locationId, orderId, kind: "order"|"reprint", text, status: "pending"|"printed"|"failed",
               attempts, lastError, createdAt, printedAt }
```

- `text` es el ticket ya armado en texto plano, sin acentos, con el ancho de `PRINT_TICKET_WIDTH` (32 caracteres para papel de 58 mm, 42 o 48 para 80 mm). La app solo lo manda a la impresora con ESC/POS y corta el papel.
- Si el ack es `failed`, el ticket vuelve a quedar pendiente hasta 5 intentos y después queda en `failed`. Un `printed` es definitivo: repetirlo no reimprime.
- Una tableta solo ve y toca lo de su sucursal. Lo de otra sucursal le responde 404.

## Tableta: WebSocket `/devices/ws`

`wss://<servidor>/devices/ws` con el header `Authorization: Bearer <token>`. Si la plataforma no deja poner headers, se manda como `?token=<token>`. Con un token malo o revocado responde 401.

Mensajes del servidor (JSON, todos con `type`):

| type | Cuándo | Datos |
| --- | --- | --- |
| `hello` | Al conectarse | `{ device, locationId, orders: PhoneOrder[] (pendientes), printJobs: PrintJob[] (pendientes) }` |
| `order.created` | Entró un pedido nuevo en su sucursal | `{ order }` |
| `order.updated` | Se cerró un pedido (desde otra tableta o desde Staff Manager) | `{ order }` |
| `print.job` | Hay un ticket nuevo por imprimir (pedido nuevo o reimpresión) | `{ job }` |

- Si revocan la tableta (o cierra sesión), el servidor cierra su WebSocket con el código **4401**; al reconectar recibe 401.
- El servidor manda un ping cada 25 s y cierra la conexión si no recibe el pong. La app tiene que reconectar sola, con espera creciente.
- Al reconectar llega otro `hello` con todo lo pendiente, así que nada se pierde aunque se haya caído el Wi-Fi.
- El WebSocket solo avisa: imprimir y confirmar se hace por REST (`/devices/print-jobs/:id/ack`).

---

## Solo en desarrollo

- `POST /dev/orders { locationId?, count? }`: crea pedidos de prueba con platillos al azar del menú activo de la sucursal, sin llamar y sin OpenAI. Pasan por el mismo camino que uno real: se guardan, avisan por WebSocket y generan el ticket. En producción responde 404.
- WebSocket `/dev/chat`: chat por texto con la IA (`npm run simulate`; requiere `OPENAI_API_KEY`).
- Docker: `docker compose --profile app up -d --build` levanta Postgres y el backend en el puerto 3000. El paso a paso para probar con Staff Manager y el teléfono está en [`docs/pruebas-locales.md`](pruebas-locales.md).

## Base de datos

En producción no se usa `synchronize`. Para crear la base:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261206_esquema.sql          # tablas
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261206_menu_otoro_precios.sql # menú de la sucursal 1
```
