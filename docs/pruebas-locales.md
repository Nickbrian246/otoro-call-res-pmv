# Prompt: entorno local de pruebas (línea con IA + Staff Manager + app en el teléfono)

> Para el agente de código, en la computadora de Nick. Copia todo este archivo tal cual.
> **Objetivo:** levantar en local, con Docker, el backend de llamadas (otoro-call-res-pmv) y Staff Manager, cargarles datos de prueba y conectar la app de la tableta (corriendo en un teléfono Android) para probar el inicio de sesión por QR y por usuario, que lleguen los pedidos y la impresión.
> **No toques producción.** No hagas push de Staff Manager ni merge a su `main`: su `main` se publica solo en AWS. Todo esto es local.

## 0. Requisitos

- Docker Desktop corriendo, Node 22, Git.
- El teléfono y la computadora en **la misma Wi-Fi**. Saca la IP local de la computadora (macOS: `ipconfig getifaddr en0`; Windows: `ipconfig`) y úsala abajo como `<IP>`.
- El archivo **`staff-manager-calls-menu.patch`** que está en el chat con Claude (los cambios de Staff Manager que todavía no se suben).
- Opcional: una llave de OpenAI, solo si quieres pedidos hablando con la IA por texto (`npm run simulate`). Para las pruebas de la tableta no hace falta.

## 1. Bajar lo más nuevo

```bash
# Backend de llamadas: main ya tiene todo (sucursales, menú, tabletas, impresión, Docker y /dev/orders).
git clone https://github.com/Nickbrian246/otoro-call-res-pmv.git   # o: git checkout main && git pull
cd otoro-call-res-pmv && git checkout main && git pull && cd ..

# Staff Manager: rama feat/phone-orders + el patch, en una rama LOCAL (no se sube).
cd staff-manager
git fetch origin
git checkout -b prueba/calls-menu origin/feat/phone-orders
git am /ruta/al/staff-manager-calls-menu.patch
cd ..
```

## 2. Backend de llamadas en Docker

En `otoro-call-res-pmv`:

1. `cp .env.example .env` y deja estos valores:
   ```env
   NODE_ENV=development
   ADMIN_API_KEY=llave-local-de-pruebas-0123456789abcdef   # cualquier texto de 16+ caracteres
   OPENAI_API_KEY=                                          # vacío está bien; ponla solo para npm run simulate
   PRINT_TICKET_WIDTH=42                                    # Epson TM-U220B (rollo de 76 mm) ≈ 40-42 columnas
   RESTAURANT_NAME=Otoro Hibachi Hoover
   DB_USER=otoro
   DB_PASSWORD=otoro
   DB_NAME=otoro
   ```
   Telnyx se queda vacío: en desarrollo arranca igual, solo que no contesta llamadas reales.
2. Levanta todo:
   ```bash
   docker compose --profile app up -d --build      # postgres (puerto 5433) + backend (puerto 3000)
   docker compose logs -f calls                    # espera "Escuchando en http://localhost:3000"
   ```
   En desarrollo las tablas se crean solas y se carga el menú de ejemplo en la sucursal 1.
3. Carga el menú real con precios actualizados en la sucursal 1:
   ```bash
   docker exec -i otoro-postgres psql -U otoro -d otoro -v ON_ERROR_STOP=1 < db/migrations/20261206_menu_otoro_precios.sql
   ```
4. Comprueba que el teléfono llega al backend: abre en el navegador del teléfono `http://<IP>:3000/health`. Debe responder `{"status":"ok"}`. Si no, revisa el firewall de la computadora (puerto 3000).

## 3. Staff Manager en local

En `staff-manager` (rama `prueba/calls-menu`):

1. `cp .env.example .env`, pon `JWT_SECRET` (`openssl rand -base64 48`) y deja `DATABASE_URL` y `DB_SYNCHRONIZE=true` como vienen.
2. Levanta la base y la app en modo dev. Corre la app con `npm run dev` y **no** en Docker: así puede hablar con el backend en `http://localhost:3000` (la conexión solo acepta https, o http hacia localhost).
   ```bash
   docker compose up -d db
   npm ci
   npm run dev                 # http://localhost:3100
   ```
3. En el navegador (`http://localhost:3100`):
   - Crea la cuenta del jefe.
   - Crea dos restaurantes: **Otoro Hoover** y **Otoro San Francisco**.
   - Ve a **Pedidos por teléfono**, conecta la línea con URL `http://localhost:3000` y la llave `ADMIN_API_KEY` del paso 2.
   - Elige **Otoro Hoover** → **Configurar en la línea** → selecciona la sucursal que ya existe, **"Otoro Hibachi Hoover"**. Importante: no crees una nueva, porque esa ya tiene el menú.
   - Elige **Otoro San Francisco** → **Configurar en la línea** (créala nueva). Agrégale 3 o 4 platillos con **Agregar platillo**.
   - En **Tabletas** de Otoro Hoover, crea el usuario `hoover.cocina` con una contraseña de 8 o más caracteres.
   - Prueba **Menú y precios**: cambia un precio y revisa que aparezca en **Histórico de precios**.

## 4. Datos de prueba (script)

Crea `scripts/seed-local.sh` en otoro-call-res-pmv. Así cualquiera repite el escenario. El script debe:

- Leer `BASE=${BASE:-http://localhost:3000}` y `KEY=$ADMIN_API_KEY`.
- Asegurar que existan las sucursales 1 y 2. Si Staff Manager ya las creó, solo las usa: `GET/POST /admin/locations`.
- Ponerle a la 1 un número de prueba (`PATCH /admin/locations/1 {"phoneNumbers":["+12055550199"]}`).
- Crear un gerente por sucursal (`POST /managers {name, phone, locationId}`).
- Crear el usuario de tableta `hoover.cocina` si no existe (`POST /admin/devices/users`).
- Generar 5 pedidos en la sucursal 1 y 3 en la 2 con **`POST /dev/orders {"locationId":1,"count":5}`**. Este endpoint solo existe fuera de producción y no usa OpenAI: el pedido pasa por el mismo camino que uno real (se guarda, avisa por WebSocket y genera el ticket).
- Imprimir al final un resumen: sucursales, cuántos pedidos y tickets pendientes hay por sucursal.

Todas las rutas y sus cuerpos están en `docs/api.md`. Los errores llegan en español en `message`.

## 5. Conectar la app (teléfono Android)

En la app de la tableta (ver `docs/app-tableta.md`):

1. URL del servidor: `http://<IP>:3000`. En la build de desarrollo de Android hay que permitir HTTP sin cifrar (`android:usesCleartextTraffic="true"` o un `network_security_config` solo para debug). Producción va con https.
2. **Prueba QR**: la app muestra el QR y el código `ABCD-EFGH`. Apruébalo de una de estas formas:
   - En Staff Manager → Pedidos por teléfono → Otoro Hoover → Tabletas → escribe el código → **Aprobar tableta**.
   - O con curl: `curl -X POST localhost:3000/admin/devices/pair/approve -H "x-api-key: $ADMIN_API_KEY" -H 'Content-Type: application/json' -d '{"code":"ABCD-EFGH","locationId":1,"approvedBy":"Nick"}'`

   La app debe entrar sola en 2–3 s y mostrar "Otoro Hibachi Hoover".
3. **Prueba usuario**: cierra sesión y entra con `hoover.cocina`.
4. **Prueba pedidos**: con la app abierta, corre `curl -X POST localhost:3000/dev/orders -H 'Content-Type: application/json' -d '{"locationId":1}'`. El pedido debe aparecer en menos de 2 s, con sonido, y generar su ticket.
5. **Prueba de sucursal**: manda un pedido a la sucursal 2 (`"locationId":2`). En el teléfono, que es de Hoover, **no** debe aparecer.
6. **Prueba impresora** (en el restaurante, o con cualquier térmica de red): en la app, Impresora → Red → IP `192.168.213.201`, puerto `9100` (es la **Epson TM-U220B** de la cocina, "Network Printer 1"). Usa **Imprimir prueba** y luego un pedido de `/dev/orders`. Es de impacto (matriz de puntos): solo texto, sin logos ni imágenes. El ticket ya viene en texto plano.
7. **Prueba de reconexión**: apaga el Wi-Fi del teléfono, genera 2 pedidos, vuelve a prender el Wi-Fi. Deben llegar los 2, y cada ticket debe salir una sola vez.
8. **Prueba de revocar**: en Staff Manager → Tabletas → **Cerrar sesión** en el teléfono. La app debe regresar sola a iniciar sesión.

## 6. Qué reportar al terminar

Una tabla con N° | Prueba | OK/FALLA | Qué pasó, con los pasos 2.4, 3, 4 y 5.2–5.8, más cualquier error de consola del backend (`docker compose logs calls`) o de Staff Manager.

## Limpiar

```bash
cd otoro-call-res-pmv && docker compose --profile app down        # agrega -v para borrar la base de pruebas
cd staff-manager && docker compose down
```
