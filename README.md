# Otoro — toma de pedidos por teléfono con IA

Recibe llamadas de Twilio Voice, conversa con el cliente usando OpenAI y toma su pedido con base en el menú guardado en Postgres. Por ahora la orden confirmada solo se imprime en consola.

## Cómo funciona

```
Cliente ──llamada──▶ Twilio ──POST /voice/incoming──▶ NestJS (responde TwiML <ConversationRelay>)
                       │
                       └──WebSocket /voice/relay──▶ NestJS ──▶ OpenAI (chat + tools, streaming)
                          Twilio hace voz↔texto                 │
                                                                └─▶ OrdersService.submit() → console.log
```

- `src/voice` — webhook TwiML, servidor WebSocket de ConversationRelay y validación de firma de Twilio.
- `src/ai` — system prompt con las restricciones, definición de tools y el ciclo de conversación por llamada.
- `src/orders` — orden en curso (precios y totales calculados por el servidor) y `OrdersService.submit`.
- `src/menu` — entidad del menú y lectura con caché en memoria. Los datos viven en `db/menu_items.sql` (`npm run db:seed` los recarga).

## Arranque

```bash
npm install
npm run db:up        # Postgres 17 + pgvector en localhost:5433
npm run start:dev    # crea la tabla y carga el menú si está vacía
npm run simulate     # en otra terminal: conversa por texto, sin Twilio (requiere OPENAI_API_KEY)
```

## Credenciales (`.env`)

| Variable | De dónde sale |
| --- | --- |
| `OPENAI_API_KEY` | https://platform.openai.com/api-keys |
| `PUBLIC_BASE_URL` | URL https pública del servidor (en local: `ngrok http 3000`) |
| `TWILIO_AUTH_TOKEN` | Twilio Console → Account Info → Auth Token |
| `TWILIO_VALIDATE_SIGNATURE` | `true` cuando las dos anteriores estén puestas (obligatorio en producción) |

El resto de variables tiene valores por defecto; ver `.env.example`.

## Configurar Twilio

1. Compra un número con capacidad de voz.
2. Acepta el "Predictive and Generative AI/ML Features Addendum" (Voice → Settings → Privacy & Security). ConversationRelay no funciona sin esto.
3. En el número, "A call comes in" → Webhook → `POST https://<PUBLIC_BASE_URL>/voice/incoming`.
4. Llama al número.
