# Loki Rent a Car — Gastos

Control de gastos y comisiones de Viviana por cada vehículo de arriendo (cada vehículo con su propio dueño).

## Reglas de negocio
- **Comisión por arriendo**: `días × $5.000` + `$10.000` de lavado por cada entrega.
- **Gastos de entrega** (pasajes, estacionamiento, bencina, Uber, alimentación): ligados al arriendo y al vehículo, con foto de respaldo.
- **Gastos del vehículo** (aceite, cambio de aceite, mantención, otros): ligados solo al vehículo.
- **Total a pagar a Viviana** = comisiones + gastos del período.
- **Liquidación por dueño**: cada dueño ve días, comisión y gastos de sus vehículos (incluye lo ya pagado: es un reporte del período).
- **Efectivo recibido** (categoría "Efectivo / abono" en Gastos o por Telegram): no es un gasto. Se usa automáticamente para pagar lo que se le debe a esa persona, cerrando sus registros pendientes más antiguos que alcance a cubrir (queda en el historial como "Pagado con efectivo"). Si ya no se le debe nada y sobra efectivo, lo sobrante es del **dueño del auto** de ese efectivo: Inicio muestra "Debe entregar $X a <dueño>" y el botón "Entregado".
- **Cómo pagó el cliente** (al registrar el arriendo, o con "+ Cobro" en un arriendo sin pago): **tarjeta** o **factura** ⇒ cobro ligado al arriendo; al dueño se le transfiere el monto menos IVA (19% incluido) y, con tarjeta, menos Transbank (2,8%). Se marca "Transferido" en Inicio → Transferir a dueños. **Efectivo** ⇒ efectivo recibido por la persona (por defecto quien hizo la entrega), igual que abajo; no cuenta como gasto de la entrega.
- **¿Hubo abono?** (al registrar el arriendo o con "+ Cobro", que acepta varios pagos por arriendo): adelanto del cliente a la empresa con su propia fecha, por **Transbank** (descuenta IVA + Transbank) o por **transferencia** (no descuenta nada; **con factura** descuenta solo IVA). Queda como cobro "Abono" a transferir al dueño; el resto se registra aparte en "¿Cómo pagó el resto?".
- Al eliminar un arriendo, sus cobros aún no transferidos se eliminan; los ya transferidos se mantienen sin arriendo.
- **Abono**: pago parcial a una persona (Inicio → Por persona → Abonar). Funciona igual que el efectivo (se usa antes que él) y lo que no alcance a cubrir queda a favor para lo próximo.
- **Pagar** (por vehículo o "Pagar todo"): cierra lo pendiente y transfiere lo que falta después de descontar el abono/efectivo a favor de la persona.
- **Inicio** muestra solo lo pendiente. Todo pago queda en **Historial de pagos**, desde donde se puede deshacer. Un efectivo ya usado no se puede borrar ni rebajar: primero se deshace el pago que lo usó.
- Tras desplegar estos cambios, correr una vez `npx convex run pagos:conciliarTodo --prod` para aplicar el efectivo pendiente que ya existía.
- **Quién pagó** (al registrar un gasto o un trabajo de Taller con costo): depende del caso.
  - Una **persona** ⇒ se le debe a ella hasta que se le pague (entra a Inicio y a la conciliación con su efectivo/abonos). En Gastos el valor por defecto es quien está usando la app.
  - **Empresa / dueño** ⇒ queda pagado desde el inicio y no se le debe a nadie; igual cuenta como gasto del auto en la liquidación por dueño. En Taller es el valor por defecto.
  - Un trabajo de Taller pagado por una persona crea además un gasto ligado (categoría cambio de aceite / mantención) que Taller mantiene al día mientras no se pague. Ya pagado no se toca, y quién pagó solo se puede cambiar mientras el registro no esté liquidado.
  - El **efectivo recibido** siempre lo recibe una persona. En Arriendos se elige **quién hizo la entrega** (se le debe la comisión).
  - Registros antiguos sin persona son de Viviana.

Las tarifas se pueden cambiar en la tabla `config` de Convex.

## Stack
- Frontend: Vite + React + TypeScript (mobile-first, PWA básica).
- Backend/BD/fotos: [Convex](https://convex.dev) — proyecto `lokigastos`, team `lokimontt`.
- La app anterior (HTML + Supabase) quedó en `legacy/index.html` como referencia.

## Desarrollo
```bash
npm install
npx convex dev   # en una terminal (sincroniza funciones con el deployment dev)
npm run dev      # en otra
```
`.env.local` lo genera `npx convex dev` (no se versiona).

## Acceso
La app pide un **PIN de 4 dígitos compartido** (`APP_PIN`). Todos ven y pueden hacer todo (Inicio, Arriendos, Gastos, Taller, Vehículos, Dueños); no hay roles ni permisos.
```bash
npx convex env set APP_PIN 1234          # dev
npx convex env set APP_PIN 1234 --prod   # producción
```
Cambiar el PIN = volver a fijar `APP_PIN`; quien tenga el PIN antiguo vuelve a la pantalla de ingreso.

**Perfil ("¿Quién eres?")**: después del PIN, cada dispositivo elige una vez quién lo usa (queda guardado en el teléfono). Es solo para el orden: lo que se registra queda con **"Registró: X"** (gastos, arriendos, Taller, vencimientos, cobros y pagos; lo que llega por Telegram queda a nombre del chofer). No da ni quita permisos.
- El nombre aparece arriba; tocándolo se cambia de persona, se **agrega** a alguien nuevo ("+ Agregar persona") o se **quita** a alguien de la lista (sus registros se mantienen; volver a agregarlo con el mismo nombre lo reactiva). Los nombres no se renombran porque identifican sus registros.
- Cerrar sesión borra el PIN y el perfil del dispositivo.
- Personas iniciales (Viviana y Emilio), una sola vez tras desplegar: `npx convex run personas:seed` (agregar `--prod` en producción). Es idempotente.
- La variable `APP_USERS` ya no se usa (se puede borrar con `npx convex env remove APP_USERS --prod`).

## Producción
- Backend: `npx convex deploy` (deployment prod `enchanted-snail-101`) sube las funciones.
- Frontend: Vercel (proyecto `lokigastos`) construye con `npm run build` usando la variable `VITE_CONVEX_URL` apuntando al deployment prod. Cada push a `main` despliega.

## Datos de ejemplo
```bash
npx convex run seed:seedDemo
```

## Bot de Telegram para choferes

La integración requiere un bot por ambiente, una cuenta de operador con acceso al proyecto Convex, las dependencias del repositorio y Python 3. Primero sincroniza las funciones del cambio con tu deployment de desarrollo. Usa el nombre exacto que figura en el dashboard de Convex. El script utiliza el dominio HTTPS estándar `<deployment>.convex.site`.

1. Desde la cuenta de Telegram que administrará el bot, abre [@BotFather](https://t.me/BotFather), ejecuta `/newbot` y guarda el token en tu gestor de contraseñas.
2. Desde la carpeta del proyecto, ejecuta estos comandos en una terminal privada, reemplazando `NOMBRE-DEL-DEPLOYMENT` por el nombre real. `setup` muestra el bot y el destino para verificarlos, solicita el token sin mostrarlo, configura los secretos en Convex y registra el webhook. Puedes repetir el comando si se interrumpe. `status` comprueba el destino registrado en Telegram. Ninguno de los dos comandos envía mensajes de chat.

   ```bash
   python3 scripts/telegram.py setup --deployment NOMBRE-DEL-DEPLOYMENT
   python3 scripts/telegram.py status --deployment NOMBRE-DEL-DEPLOYMENT
   python3 scripts/telegram.py invite --deployment NOMBRE-DEL-DEPLOYMENT --name "Viviana"
   ```

3. Comparte el enlace de invitación únicamente con esa persona. La primera cuenta que lo abra y pulse **Iniciar** podrá vincularse. Si vence, genera uno nuevo. El operador crea las invitaciones desde el CLI autenticado.
4. En desarrollo, prueba un gasto con una patente existente y una foto de boleta. Confirma en el chat y revisa que aparezca una sola vez en **Gastos**, con el monto y el respaldo correctos. Prueba también cancelar otro gasto, reutilizar la invitación desde otra cuenta y volver a pulsar un botón de confirmación antiguo. Ninguna de estas pruebas debería crear un segundo gasto.
5. Una vez validado en desarrollo, despliega las funciones en el destino de producción autorizado. Repite `setup` con el bot de producción y crea invitaciones nuevas en ese destino. Cada bot entrega sus mensajes a un solo webhook. Evita compartir un bot entre desarrollo y producción.

### Lectura opcional de boletas con Google Cloud Vision

Al activar el reconocimiento de texto (OCR), el backend puede enviar las fotos de boletas a Google Cloud Vision para sugerir datos al chofer. El registro manual sigue disponible si falta la clave, la lectura falla o la boleta es ilegible. El chofer debe revisar el borrador antes de guardar.

1. En Google Cloud Console, selecciona un proyecto para esta integración, vincula su cuenta de facturación y habilita la **Cloud Vision API**. Revisa los precios y, en **APIs y servicios → Cloud Vision API → Cuotas**, ajusta las cuotas editables a tu volumen esperado. El procesamiento puede generar cargos por imagen. [Configuración de Vision](https://cloud.google.com/vision/docs/setup) · [Precios](https://cloud.google.com/vision/pricing).
2. En **APIs y servicios → Credenciales**, crea una clave de API. En las restricciones de API de esa clave, selecciona **Restringir clave → Cloud Vision API** y guarda los cambios. Usa una clave separada por ambiente.
3. Ejecuta el siguiente comando desde una terminal privada y pega la clave cuando se solicite. El comando escribe `GOOGLE_VISION_API_KEY` en Convex mediante la entrada estándar del CLI. Para probarlo, envía una boleta de prueba desde la cuenta vinculada y revisa el monto antes de confirmar.

   ```bash
   python3 scripts/telegram.py vision-setup --deployment NOMBRE-DEL-DEPLOYMENT
   ```

4. Para volver a la carga manual, elimina `GOOGLE_VISION_API_KEY` en las variables de entorno del deployment correspondiente.
