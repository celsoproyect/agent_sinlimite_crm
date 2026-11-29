# Automatización de comentarios por palabra clave

Auditoría del 2026-11-29 de cómo el CRM responde a los comentarios en Instagram (y, desde la rama `feature/fb-comment-automation`, en las publicaciones de una página de Facebook), comparado con las reglas de Meta para las *private replies*.

## Reglas de Meta (documentación actual, Graph API v27.0)

| Regla | Instagram (graph.instagram.com) | Facebook (Messenger Platform) |
|---|---|---|
| Endpoint | `POST /{ig-user-id}/messages` (usamos `me/messages`) con `recipient: { comment_id }` | `POST /{page-id}/messages` con `recipient: { comment_id }` y el token de la página |
| Permisos | `instagram_business_basic`, `instagram_business_manage_comments` (y `instagram_business_manage_messages` para la conversación) | `pages_messaging` (envío), `pages_read_engagement` (leer comentarios y publicaciones), `pages_manage_engagement` (respuesta pública), `pages_manage_metadata` (webhook `feed`) |
| Plazo | 7 días desde que se escribió el comentario (en un Live, solo durante la transmisión) | 7 días desde que se creó el comentario o la publicación |
| Cuántos mensajes | **Uno** por comentario | **Uno** por comentario |
| Después | Solo si la persona responde: se abre la ventana normal de 24 horas | Igual: solo cuando la persona responde, dentro de 24 horas |
| Formato | Texto, con *quick replies* | Texto o plantilla de botones (el ejemplo oficial usa una), sin plantillas genéricas a otras páginas |

Fuentes: developers.facebook.com → Instagram Platform → *Private Replies*; Messenger Platform → *Private Replies*; Graph API → *Webhooks for Pages* (`feed`); Graph API → *Comments* (`POST /{comment-id}/comments`).

## Cómo funciona hoy en Instagram

1. **Webhook.** `/api/instagram/webhook` recibe `comments` y `live_comments`. `parseInstagramComments` (`src/lib/instagram/webhook.ts`) descarta los comentarios de la propia cuenta: los que vienen con `from.id` igual a la cuenta conectada y los que traen su `@usuario`.
2. **Idempotencia.** `processComment` (`src/lib/instagram/comments.ts`) reclama cada comentario insertándolo en `instagram_comments`, que tiene un índice único `(account_id, comment_id)` (migración 079). Un webhook reenviado choca con `23505` y se detiene: nunca se responde dos veces al mismo comentario.
3. **Regla.** `pickRule` (`keywords.ts`) busca primero las reglas de esa publicación, luego las generales y por último las de "cualquier comentario". La coincidencia es por palabra completa y no distingue acentos.
4. **Respuesta pública** (opcional): solo si la regla tiene textos públicos. Rota entre ellos.
5. **Respuesta privada** (`sendRuleDm`): **un solo mensaje** con `recipient.comment_id`.
   - Si la regla tiene botón (o pide seguir la cuenta), el mensaje es el texto de apertura más una *quick reply* `IGRULE:<id>` (por ejemplo "Enviarme el enlace"). Queda en estado `awaiting_tap`.
   - Si no tiene botón, el mensaje es el texto de la regla con su enlace (sin archivos).
6. **Después del mensaje.** No se envía nada más. Cuando la persona toca el botón o escribe cualquier cosa, `deliverPendingRuleContent` (desde `inbound.ts`) reclama la fila (`awaiting_tap` → `delivered`) y entonces envía el contenido: el artículo del catálogo, el archivo (PDF o imagen), el texto con el enlace y la automatización. Va dentro de la ventana de 24 horas que abrió la respuesta de la persona. Un doble toque no entrega dos veces.
7. **Límite por hora y cola.** Por encima de `dm_hourly_limit` el mensaje espera como `queued`, y `drainInstagramDmQueue` lo envía después. Lo que pase de los 7 días queda como `expired`.
8. **Respuesta a mano.** Desde la pestaña Comentarios, un agente puede enviar la única respuesta privada si no salió ninguna (409 `already_messaged`) y si no han pasado los 7 días (409 `too_old`).

## Resultado

| Punto pedido | Estado antes | Estado ahora |
|---|---|---|
| Usa private replies con `recipient.comment_id` | ✅ Sí | ✅ Sí |
| Un mensaje por comentario | ⚠️ Casi: si fallaba el envío con botón, se reintentaba con el contenido ante **cualquier** error, incluso un timeout en el que el primero pudo haber llegado | ✅ El reintento solo ocurre si Meta respondió con un rechazo 4xx (nada llegó). Un error de red o un 5xx deja el comentario como `failed`, sin segundo mensaje. |
| Dentro de los 7 días | ⚠️ Solo la cola miraba la edad, contada desde la recepción y sin margen. El procesamiento normal no la miraba. | ✅ `canStillReplyPrivately` (`src/lib/comments/private-reply.ts`) se usa al procesar, en la cola (antes de reclamar y justo antes de enviar) y en la respuesta a mano. Corta **1 hora antes** del plazo de Meta y usa la hora del comentario cuando el webhook la trae (`entry.time` en Instagram, `created_time` en Facebook). |
| Botón → la persona toca o responde → enlace, PDF, etc. | ✅ Sí (`awaiting_tap` → `delivered`) | ✅ Sí |
| Si no responde, no se envía nada más | ✅ Sí | ✅ Sí (con test) |
| Idempotencia por `comment_id` | ✅ Índice único (account_id, comment_id) | ✅ Igual (con test). La respuesta a mano ahora también reclama la fila (`sending`) antes de enviar, para que dos personas del equipo, o la cola y una persona, no envíen dos mensajes. |
| No responder a los propios comentarios | ✅ Sí | ✅ Sí (con test) |

### Cambios aplicados

- `src/lib/comments/private-reply.ts` (nuevo): reglas compartidas por Instagram y Facebook. Incluye `PRIVATE_REPLY_WINDOW_MS`, el margen de seguridad de 1 hora, `toEpochMs`, `canStillReplyPrivately` e `isMetaRefusal`.
- `src/lib/instagram/comments.ts`:
  - el reintento solo ocurre ante un rechazo de Meta;
  - se comprueba la edad antes del mensaje privado;
  - la cola vuelve a comprobar la edad justo antes de enviar.
- `src/lib/instagram/webhook.ts`: `InstagramComment.createdAt` sale de `entry.time`.
- `src/app/api/instagram/comments/[id]/reply/route.ts`: la respuesta privada a mano reclama la fila antes de enviar, y el margen de 7 días es el mismo que el del motor.
- Tests: `src/lib/instagram/comment-private-reply.test.ts`.

## Facebook (páginas)

Desde la migración 086 y el módulo `facebook_comments` (encima de `messenger`, apagado por defecto), las mismas reglas de palabras clave responden también a los comentarios en las publicaciones de la página de Facebook conectada. Se usan la misma pantalla (`/instagram`, pestaña Palabras clave) y el mismo motor (`pickRule`).

### Flujo

1. **Webhook.** `/api/messenger/webhook` (objeto `page`) recibe el campo `feed`. `parseFacebookComments` (`src/lib/messenger/webhook.ts`) solo acepta `item = comment` con `verb = add`. Ignora las ediciones, los borrados, las reacciones, las publicaciones nuevas, los comentarios no publicados (`published = 0`) y los comentarios de la propia página (`from.id` igual al id de la página). La hora sale de `created_time`, o de `entry.time` si no viene.
2. **Idempotencia.** `processFacebookComment` (`src/lib/messenger/comments.ts`) reclama el comentario insertándolo en `instagram_comments` con `channel = 'facebook'`. El índice único `(account_id, comment_id)` detiene un webhook reenviado.
3. **Regla.** Solo las reglas cuyo `channels` incluye `facebook` (`rulesForChannel`), de la cuenta dueña de la página. Las de una publicación concreta van primero, luego las de todas las publicaciones y luego las de "cualquier comentario".
4. **Respuesta pública** (opcional, apagada por defecto): solo si la regla tiene `facebook_public_reply`. Es `POST /{comment-id}/comments` con el token de la página (`pages_manage_engagement`), y `{{username}}` se cambia por el nombre de pila.
5. **Respuesta privada:** `POST /{page-id}/messages` con `recipient: { comment_id }` y el token de la página (`pages_messaging`). Es **un solo mensaje**:
   - con botón, es una plantilla de botones con el postback `IGRULE:<id>` y queda `awaiting_tap`;
   - sin botón, es el texto de la regla con su enlace;
   - si Meta rechaza la plantilla con un 4xx, en su lugar va el texto con el enlace, y sigue siendo el único mensaje;
   - un error de red o un 5xx deja `failed` sin segundo intento.
6. **Plazo.** `canStillReplyPrivately` corta 1 hora antes de los 7 días. Lo que se pase queda `expired`.
7. **Después.** La respuesta trae el PSID (`recipient_id`), con el que se abre la conversación de Messenger en la bandeja. No se envía nada más hasta que la persona toca el botón o escribe. Entonces `deliverPendingFacebookRuleContent` (desde `src/lib/messenger/inbound.ts`) reclama la fila (`awaiting_tap` → `delivered`) y envía, dentro de la ventana de 24 horas, el artículo del catálogo, el archivo (PDF o imagen), el texto con el enlace y la automatización. Un doble toque no entrega dos veces, y ese mensaje no pasa por la IA ni por los flujos.
8. **Respuesta a mano.** En la pestaña Comentarios, la misma ruta (`/api/instagram/comments/[id]/reply`) responde en Facebook cuando la fila es de Facebook, con las mismas comprobaciones (un solo mensaje privado y 7 días).

### Aislamiento

- **Entre cuentas.** Una página pertenece a una sola cuenta del CRM (`findMessengerConnectionByPage`). Las reglas, las filas y la entrega pendiente se filtran siempre por `account_id`, y el mismo `comment_id` en dos cuentas son dos filas distintas (con tests).
- **Entre canales.**
  - Instagram solo usa las reglas con `instagram` y nunca entrega ni reclama una fila de Facebook.
  - Facebook solo usa las reglas con `facebook`.
  - Las filas de Facebook no cuentan para el límite por hora de Instagram (`dm_sent_at`), no entran en la cola y tienen `source = 'facebook'`, así que no aparecen en el informe de Instagram.
- **Antes de la migración 086** el comentario no se puede registrar (falta la columna `channel`), así que no se responde nada.

### Decisiones conservadoras

- No hay IA de comentarios ni ofertas por publicación en Facebook: solo reglas.
- No hay requisito de "seguir la cuenta" en Facebook.
- El campo `feed` se suscribe al conectar. Las páginas conectadas antes deben reconectarse. Si Meta rechaza `feed` (falta el permiso), la bandeja de Messenger se conecta igual, sin comentarios.
- Si la respuesta privada no trae PSID, no se puede abrir la conversación y el contenido no se entrega al tocar el botón. Meta siempre lo devuelve en la documentación actual.

### Tests

`src/lib/messenger/comments.test.ts`:

- el parseo de `feed`;
- la plantilla de botones;
- la idempotencia;
- los 7 días;
- el reintento solo ante un 4xx;
- que no se envía nada hasta que la persona responde, y luego una sola entrega;
- el aislamiento entre cuentas y entre canales;
- la migración pendiente.
