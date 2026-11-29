# Auditoría para la App Review de Meta (Tech Provider)

Fecha: 2026-11-28 · Rama: `feature/meta-app-review` · App de Meta: "Agentes Sin Límite" (611267878454401)

Estado del código **antes** de la fase 2. WhatsApp queda fuera del alcance.
Versión vigente de la Graph API según el changelog de Meta: **v27.0** (4 de noviembre de 2026). El código de Instagram usaba `v23.0` fijo.

| # | Punto | Estado | Archivos | Qué falta |
|---|-------|--------|----------|-----------|
| 1 | Instagram API with Instagram Login (OAuth en instagram.com, `instagram_business_basic`, `instagram_business_manage_messages`, `instagram_business_manage_comments`), token de larga duración y renovación | **Existe** | `src/lib/instagram/api.ts` (`buildInstagramAuthUrl`, `exchangeInstagramCode`, `refreshInstagramToken`), `src/app/api/integrations/instagram/{connect,callback}`, `src/lib/instagram/connection.ts` (`refreshExpiringInstagramTokens`, cada 6 h en `server-schedulers.ts`, renueva 15 días antes de vencer) | Versión de la Graph API fija en `v23.0`; pasarla a `META_GRAPH_VERSION` (por defecto `v27.0`). |
| 2 | Facebook Login for Business (`pages_show_list`, `pages_messaging`, `pages_manage_metadata`, `business_management`), selección de Página y Page Access Token | **No existe** | — | Todo: login con `config_id`, intercambio del código, token de larga duración, lista de Páginas, selección y guardado del token de la Página. |
| 3 | URIs de redirección OAuth y validación de `state` | **Parcial** | Instagram: `signInstagramState`/`verifyInstagramState` (HMAC-SHA256, 15 min, mismo usuario y cuenta al volver) | Lo mismo para Facebook/Messenger. |
| 4 | Webhook con `hub.verify_token`/`hub.challenge` y firma `X-Hub-Signature-256` | **Parcial** | `src/app/api/instagram/webhook/route.ts` (verifica con `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`; firma con `INSTAGRAM_APP_SECRET` o `META_APP_SECRET`, `verifyMetaWebhookSignature`) | Webhook de Messenger (objeto `page`). |
| 5 | Suscripción de la cuenta o Página a los webhooks al conectar | **Parcial** | `subscribeInstagramWebhooks` (`messages`, `messaging_postbacks`, `messaging_referral`, `comments`, `live_comments`) en el callback | Suscripción de la Página (`/{page-id}/subscribed_apps`). |
| 6 | DMs y comentarios de Instagram y mensajes de Messenger en la bandeja con el canal correcto | **Parcial** | `src/lib/instagram/inbound.ts`, `comments.ts`, `webhook.ts` (canal `instagram`) | Messenger: parser, contacto (`messenger_id`), conversación con canal `messenger`. |
| 7 | El agente de IA responde por la API (DM, comentario, Messenger) respetando las 24 h | **Parcial** | Instagram: `send.ts` (los envíos del motor van a Instagram según el canal), respuestas públicas y privadas a comentarios (`comments.ts`, `comment-ai.ts`); fuera de 24 h Meta rechaza y se responde 409 `window_closed` | Messenger. La ventana se detecta solo por el error de Meta, no se calcula antes de enviar. |
| 8 | Paso a humano: respuesta desde la bandeja, etiqueta `HUMAN_AGENT` (hasta 7 días), la IA se pausa | **Parcial** | La bandeja responde por Instagram (`sendInstagramFromConversation` en `src/lib/whatsapp/send-message.ts`). La IA se pausa al asignar, en el handoff y cuando el dueño escribe desde la app de Instagram (`handleEcho`). | No se usa `HUMAN_AGENT`: después de 24 h el envío falla. Si un miembro del equipo responde desde la bandeja sin asignarse el chat, la IA sigue respondiendo. Nada para Messenger. |
| 9 | Desconectar canal: revocar o borrar tokens, cancelar la suscripción y programar el borrado a 30 días | **Parcial** | `src/app/api/integrations/instagram/disconnect/route.ts` → `fileInstagramDeletion` (borra el token y programa la purga a 30 días; migración 084) | No cancela la suscripción a webhooks antes de borrar el token. Nada para Messenger. |
| 10 | Callbacks de desautorización y de eliminación de datos (`signed_request`, `{ url, confirmation_code }`, página de estado) | **Parcial** | Instagram: `/api/instagram/deauthorize`, `/api/instagram/data-deletion`, `/data-deletion?code=`, `src/lib/instagram/data-deletion.ts` (migración 084) | Los mismos callbacks para Facebook Login (Messenger), firmados con el App Secret de la app de Meta. |
| 11 | Tokens cifrados en Supabase | **Existe** | `src/lib/whatsapp/encryption.ts` (AES-256-GCM con `ENCRYPTION_KEY`); `instagram_connections` con RLS sin políticas (solo service role) | La variable se llama `ENCRYPTION_KEY`, no `TOKEN_ENCRYPTION_KEY`. Renombrarla dejaría inservibles los tokens ya guardados (WhatsApp e Instagram), así que se documenta en vez de cambiarla. |
| 12 | Multi-tenant: cada negocio ve solo sus canales y conversaciones | **Existe** | RLS por `account_id` en `conversations`, `messages`, `contacts`; el webhook se enruta por `entry.id` a una sola cuenta; una cuenta de Instagram solo puede estar en una cuenta del CRM (`in_use`); los envíos filtran el contacto por `account_id` | Faltan tests que lo demuestren. Messenger debe seguir la misma regla (una Página = una cuenta). |
| 13 | Logs de errores de la API de Meta sin contenido de los mensajes | **Parcial** | Los errores de Meta se registran con su mensaje (`InstagramApiError`); no se registra el texto a propósito | Varios `console.error` imprimen el objeto de error de Supabase completo, cuyo `details` puede traer la fila que falló (con el texto del mensaje). No se registran `code`/`error_subcode`/`fbtrace_id` de forma estructurada. |

## Pantalla Canales e idioma

- Canales → Instagram (`src/components/channels/instagram-settings.tsx`) ya muestra estado, @usuario y foto, y los botones Conectar/Desconectar. No explica qué permisos se piden ni para qué.
- No hay tarjeta de Facebook Messenger.
- La interfaz ya es bilingüe (next-intl, `messages/es.json` y `en.json`) y el selector de idioma (`LocaleSwitcher`) está en el encabezado, así que Canales, la bandeja y la conversación se pueden mostrar en inglés para los videos.

## Conclusión

Instagram está casi listo para la revisión. Falta sobre todo **Facebook Messenger completo** (puntos 2–10), la **etiqueta HUMAN_AGENT** con la pausa de la IA cuando responde un humano, **cancelar la suscripción al desconectar**, **logs sin contenido**, tests y el material para la revisión.
