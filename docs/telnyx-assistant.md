# Configurar el AI Assistant de Telnyx

En esta versión Telnyx maneja toda la llamada: contesta, transcribe, conversa con su modelo y habla con su voz. Este backend solo le da el menú y recibe los pedidos, a través de tres **webhook tools**.

Base: `https://<tu-servidor>` (en local: `ngrok http 3000`).

## 1. Secreto compartido

1. Genera un secreto largo al azar (por ejemplo `openssl rand -hex 32`) y ponlo en `ASSISTANT_TOOL_SECRET` del servidor.
2. En Telnyx, guárdalo como **integration secret** con el nombre `otoro_tool_secret` (Mission Control → Integration Secrets).
3. En cada tool de abajo, agrega el header:
   - `x-otoro-secret`: `{{#integration_secret}}otoro_tool_secret{{/integration_secret}}`

Así el modelo nunca ve el secreto y nadie más puede mandar pedidos falsos.

## 2. Tools

En el asistente → pestaña **Agent** → Tools → Create New → **Webhook**.

### `get_menu`
- Método `GET`, URL `https://<tu-servidor>/assistant/menu`
- Descripción: `Returns the current menu with item ids, prices, ingredients and choices. Call it at the start of the call and whenever you need to check an item or price.`
- Sin parámetros.

### `price_order`
- Método `POST`, URL `https://<tu-servidor>/assistant/orders/preview`
- Descripción: `Calculates the order total with the official prices. Call it right before reading the order back to the caller. It does not send anything to the kitchen.`
- Body parameters:

```json
{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "description": "Every item the caller ordered.",
      "items": {
        "type": "object",
        "properties": {
          "item_id": { "type": "integer", "description": "The item id from get_menu." },
          "name": { "type": "string", "description": "Exact item name from get_menu, if you don't have the id." },
          "quantity": { "type": "integer" },
          "notes": { "type": "string", "description": "Choices or requests, e.g. 'steamed rice', 'teriyaki flavor'. Empty if none." }
        },
        "required": ["quantity"]
      }
    }
  },
  "required": ["items"]
}
```

### `submit_order`
- Método `POST`, URL `https://<tu-servidor>/assistant/orders`
- Descripción: `Sends the confirmed order to the kitchen. Call it only after you read the order and total back and the caller said yes.`
- Body parameters: el mismo schema de `price_order` más `customer_name` (string, requerido: `The name for the order.`).
- **Preset body field** (el modelo no lo ve): `customer_phone` = `{{telnyx_end_user_target}}`

Telnyx manda el header `x-telnyx-call-control-id`; el backend lo usa para no duplicar el pedido si la tool se reintenta en la misma llamada.

## 3. Respuestas

Siempre regresan HTTP 200 (salvo secreto inválido → 401):

- Éxito: `{ "ok": true, "items": [...], "total": "$19.00", ... }` (`submit_order` agrega `"status": "sent_to_kitchen"`).
- Error que el modelo debe corregir o explicar: `{ "ok": false, "error": "\"Pizza\" is not on the menu..." }`.

## 4. Instrucciones del asistente

Quita el menú escrito a mano de las instrucciones (así no hay dos menús con precios distintos) y agrega algo como:

```
MENU AND PRICES: Call get_menu at the start of the call. It is your only source for items, ingredients and prices. Never invent items or prices.

ORDER TOTAL: Before confirming, call price_order with the full order and read back the items and the total it returns. Never compute totals yourself.

SENDING THE ORDER: Only after the caller says the order is correct, call submit_order with the items and the customer's name. If it returns ok:false, fix what the error says or explain it to the caller. If it returns ok:true, tell the caller it's confirmed and the pickup time.
```

Para pasar la llamada a un gerente, usa la tool **Transfer** que ya trae Telnyx (en Tools → Transfer) con el número del gerente.
