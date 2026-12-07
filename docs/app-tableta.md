# App de la tableta del restaurante: plan para empezar el desarrollo

> Prompt para el agente de código. Copia todo este archivo tal cual.
> El contrato completo de la API está en [`docs/api.md`](api.md) de este mismo repo (otoro-call-res-pmv). Léelo antes de empezar.

## Qué vamos a construir

Una app **Flutter** (Android primero) que corre en una tableta, o por ahora en un teléfono, dentro de cada sucursal de Otoro Hibachi. Hace tres cosas:

1. **Iniciar sesión** de dos formas: mostrando un **QR** que el jefe escanea desde Staff Manager, o con **usuario y contraseña**.
2. **Avisar al instante** cuando entra un pedido por teléfono (lo tomó la IA): suena una alerta y el pedido aparece en pantalla. Desde ahí se marca como recogido, como que no vino, o como cancelado.
3. **Imprimir el ticket** en la impresora térmica del restaurante. **La impresora no tiene internet**: la app la alcanza por **Bluetooth** o por la **Wi-Fi local** (IP:9100), le manda el ticket y le confirma al servidor que se imprimió.

El backend ya existe y está probado: NestJS en `otoro-call-res-pmv`. En desarrollo corre en `http://<ip-de-la-compu>:3000`; en producción tendrá una URL https. La app **no** guarda ni calcula precios: todo lo que muestra o imprime viene del servidor.

## Por qué Flutter

Flutter es buena elección, no hay que cambiar de lenguaje:
- El dueño ya tiene otra app en Flutter (otoro_company), así que se reusa experiencia y tooling.
- Tiene librerías maduras para lo difícil de esta app: imprimir en térmicas por Bluetooth y por red (ESC/POS), dibujar QR, WebSocket, almacenamiento seguro y mantener la pantalla encendida.
- Las tabletas Android baratas son el objetivo. Una app nativa en Kotlin daría más control sobre Bluetooth, pero el costo de mantener dos stacks no vale la pena.

## Paquetes sugeridos (verifica las versiones actuales en pub.dev)

| Necesidad | Paquete |
| --- | --- |
| HTTP | `dio` (o `http`) |
| WebSocket con reconexión | `web_socket_channel` |
| Guardar el token | `flutter_secure_storage` |
| Dibujar el QR | `qr_flutter` |
| Armar los bytes ESC/POS | `esc_pos_utils_plus` |
| Imprimir por Bluetooth clásico (SPP, la mayoría de las térmicas baratas) | `print_bluetooth_thermal` (o `blue_thermal_printer`) |
| Imprimir por Wi-Fi local | `dart:io` `Socket.connect(ip, 9100)` y mandar los bytes |
| Pantalla siempre encendida | `wakelock_plus` |
| Sonido de alerta | `audioplayers` |
| Mantener vivo el WebSocket con la app en segundo plano | `flutter_foreground_task` (servicio en primer plano de Android) |
| Estado | `riverpod` (o el que prefieras, pero uno solo) |

## Pantallas

1. **Configuración inicial** (solo la primera vez, o desde Ajustes): URL del servidor (por defecto la de producción; editable para desarrollo).
2. **Iniciar sesión**, con dos pestañas:
   - **QR**: llama `POST /devices/pair { name }` (el nombre lo escribe el usuario, p. ej. "Tableta cocina"). Muestra el QR con el texto de `qr`, y debajo, en grande, el código `display` (ABCD-EFGH). Hace polling a `POST /devices/pair/poll { pollToken }` cada 2–3 s. Con `approved`, guarda el `token` y entra. Con `expired`, pide otro código solo.
   - **Usuario**: `POST /devices/login { username, password, name }`. Muestra el mensaje de error del servidor tal cual (viene en español). Si responde 429, dice que espere unos minutos.
3. **Pedidos** (pantalla principal):
   - Arriba: nombre de la sucursal (`GET /devices/me`) y el estado de la conexión (conectado, reconectando) y de la impresora (lista, sin conexión, sin papel o error).
   - Lista de pedidos pendientes, lo más nuevo arriba, con número, nombre, teléfono, hora, platillos con cantidad y notas, y total.
   - Un pedido nuevo entra con animación y **sonido** que se repite cada 10 s hasta que alguien lo toque ("visto").
   - Botones en cada pedido: **Recogido**, **No vino** (pide confirmación, porque manda al cliente a la blacklist), **Cancelar** y **Reimprimir**. Usan `POST /devices/orders/:id/status` y `POST /devices/orders/:id/reprint`.
   - Pestaña de **historial**: `GET /devices/orders?status=picked_up,no_show,cancelled&limit=50`.
4. **Impresora**:
   - Elegir el tipo: Bluetooth (lista de dispositivos emparejados) o Red (IP y puerto, 9100 por defecto).
   - Elegir el ancho del papel: 58 mm o 80 mm. Es solo para la vista previa; el texto ya viene armado del servidor.
   - Botón **Imprimir prueba**.
   - Interruptor **Imprimir automáticamente** (encendido por defecto).
   - Solo **un** dispositivo por sucursal debería imprimir. Si hay dos tabletas, en la otra se apaga la impresión automática.
5. **Ajustes**: nombre de la tableta, URL del servidor y **Cerrar sesión** (`POST /devices/logout` y borra el token).

## La impresora que hay hoy

- **Epson TM-U220B** en la cocina, etiquetada "Network Printer 1", con IP **192.168.213.201** en la red local, puerto **9100**. Es de **impacto** (matriz de puntos, papel de 76 mm, unas 40–42 columnas): ESC/POS solo en texto, sin imágenes, logos ni QR. Usa el modo de red (socket TCP a IP:9100), no Bluetooth.
- La IP se configura **por sucursal** en la app (pantalla Impresora), no en el código.
- En el servidor, la sucursal debe tener `PRINT_TICKET_WIDTH=42` (o 40 si se corta).

## Tiempo real e impresión

```
Al entrar ──▶ abre WSS /devices/ws (Authorization: Bearer <token>)
             ◀── hello { orders, printJobs }      → pinta pedidos; imprime los printJobs pendientes
             ◀── order.created { order }          → agrega el pedido, suena la alerta
             ◀── print.job { job }                → lo mete a la cola local de impresión
             ◀── order.updated { order }          → lo quita de pendientes / lo actualiza
Cola de impresión (de uno en uno, en orden de llegada):
  manda job.text a la impresora (ESC/POS: init, texto, 3 saltos, corte)
  ok   → POST /devices/print-jobs/:id/ack { status: "printed" }
  fallo→ POST /devices/print-jobs/:id/ack { status: "failed", error: "<motivo>" } y aviso visible en pantalla
```

Reglas importantes:
- **Nunca imprimir dos veces el mismo `job.id`.** Lleva en memoria los ids ya impresos. El servidor puede volver a mandar el mismo job en un `hello` si el ack no llegó.
- Si el WebSocket se cae, **reconecta con espera creciente** (1, 2, 4, 8… hasta 30 s). Mientras reconecta, cada 15 s consulta `GET /devices/print-jobs` y `GET /devices/orders` para no perderse nada.
- Si cualquier llamada responde **401**, la sesión fue revocada: borra el token y regresa a la pantalla de inicio de sesión.
- El ticket viene **en texto plano y sin acentos** a propósito, para que funcione en cualquier impresora térmica. No le cambies el formato; si hace falta, solo agrégale negritas o tamaño doble al encabezado.
- La pantalla no se apaga (`wakelock_plus`) y el WebSocket sigue vivo con la app minimizada (servicio en primer plano en Android).

## Cómo probar sin tableta (con un teléfono)

1. En la compu: `npm run db:up`, luego `npm run start:dev` en `otoro-call-res-pmv`. En desarrollo, sin `ADMIN_API_KEY`, los endpoints de admin no piden llave.
2. En el teléfono, en la misma Wi-Fi, abre la app con la URL `http://<ip-de-la-compu>:3000`.
3. **Probar el QR** (mientras Staff Manager todavía no escanea): la app muestra el código, y lo apruebas a mano:
   ```bash
   curl -X POST localhost:3000/admin/devices/pair/approve -H 'Content-Type: application/json' \
     -d '{"code":"ABCD-EFGH","locationId":1,"approvedBy":"Nick"}'
   ```
4. **Probar el login**: crea un usuario y entra con él desde la app:
   ```bash
   curl -X POST localhost:3000/admin/devices/users -H 'Content-Type: application/json' \
     -d '{"username":"hoover.cocina","password":"una-clave-larga","locationId":1}'
   ```
5. **Generar un pedido de prueba**: `npm run simulate` (chat por texto con la IA; requiere `OPENAI_API_KEY`). Pide algo, da un nombre y confirma. El pedido debe llegarle al teléfono y salir el ticket.
6. **Probar la impresora**: empareja la térmica por Bluetooth en Android, elígela en la app y usa **Imprimir prueba**. Si la impresora es de red, pon su IP local y el puerto 9100.

## Criterios de aceptación

- [ ] Entra por QR y por usuario/contraseña. El token sobrevive a cerrar y abrir la app.
- [ ] Un pedido nuevo aparece en menos de 2 s, suena, y el ticket sale solo una vez.
- [ ] Con el Wi-Fi apagado 1 minuto y luego encendido, los pedidos y tickets de ese minuto llegan y se imprimen sin duplicados.
- [ ] Si la impresora está apagada, la app lo dice en pantalla, manda el ack `failed` y reintenta cuando vuelve.
- [ ] Recogido, No vino, Cancelar y Reimprimir funcionan, y se reflejan en las otras tabletas de la sucursal (por `order.updated`).
- [ ] Al revocar la tableta desde el servidor, la app regresa sola al inicio de sesión.
- [ ] Una tableta de una sucursal nunca ve pedidos de otra.

## Fuera de alcance por ahora

- iOS (primero Android).
- Editar menú o precios desde la tableta: eso se hace en Staff Manager.
- Cobrar: el cliente paga en el mostrador (SkyTab).
