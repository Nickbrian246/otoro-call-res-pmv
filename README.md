# Otoro — pedidos por teléfono con el AI Assistant de Telnyx

En esta versión Telnyx maneja toda la llamada (voz, contexto y conversación con su propio modelo). Este backend es la fuente de verdad del menú y recibe los pedidos: el asistente lo llama con **webhook tools** para leer el menú, calcular el total y mandar el pedido confirmado. Por ahora la orden confirmada solo se imprime en consola.

## Cómo funciona

```
Cliente ──llamada──▶ Telnyx AI Assistant (STT + modelo + voz)
                          │  get_menu       → GET  /assistant/menu
                          │  price_order    → POST /assistant/orders/preview
                          └  submit_order   → POST /assistant/orders  ──▶ OrdersService.submit()
```

- `src/assistant` — endpoints de las tools, validación del pedido contra el menú y secreto compartido.
- `src/orders` — orden con precios y totales calculados por el servidor y `OrdersService.submit`.
- `src/menu` — entidad del menú y lectura con caché en memoria. Los datos viven en `db/menu_items.sql` (`npm run db:seed` los recarga).

Los precios siempre salen de Postgres: si el modelo dice otro precio o un platillo que no existe, el backend lo rechaza y le explica al modelo por qué.

## Arranque

```bash
npm install
npm run db:up        # Postgres 17 + pgvector en localhost:5433
npm run start:dev    # crea la tabla y carga el menú si está vacía
```

Prueba rápida:

```bash
curl localhost:3000/assistant/menu
curl -X POST localhost:3000/assistant/orders/preview -H 'Content-Type: application/json' \
  -d '{"items":[{"name":"California Roll","quantity":2}]}'
```

## Configurar Telnyx

Ver [docs/telnyx-assistant.md](docs/telnyx-assistant.md): secreto compartido, las tres tools y qué poner en las instrucciones del asistente.

## Variables (`.env`)

| Variable | Para qué |
| --- | --- |
| `ASSISTANT_TOOL_SECRET` | Header `x-otoro-secret` que manda Telnyx. Obligatorio en producción. |
| `DB_*` | Postgres |
