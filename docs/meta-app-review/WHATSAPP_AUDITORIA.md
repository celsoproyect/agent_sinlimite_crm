# Auditoría de la integración de WhatsApp

Fecha: 2026-11-29. Rama: `feature/whatsapp-tech-provider`. Objetivo: saber qué usa hoy WhatsApp antes de convertir el CRM en Tech Provider (Embedded Signup v4 + Coexistence) sobre la app **Agentes Sin Límite** (ID `611267878454401`, portafolio Infra 360 TI SRL).

> Este documento no contiene secretos. Los tokens se consultaron con scripts de solo lectura que nunca los imprimen.

## 1. Resumen

| Pregunta | Respuesta |
|---|---|
| ¿En qué app corre hoy el número propio? | **Ya corre en la app nueva `611267878454401`.** El token guardado es de esa app y la WABA solo tiene suscrita esa app. |
| ¿Qué depende de la app vieja `1686036882462374`? | **Nada.** Ni el código, ni las variables, ni la suscripción de la WABA la mencionan. |
| ¿Cómo se conecta un número hoy? | A mano, por cuenta: el dueño pega phone_number_id, WABA ID, token y verify token en Configuración → WhatsApp. |
| ¿Hay multi-tenant? | Sí: una fila de `whatsapp_config` por cuenta, y el webhook enruta por `phone_number_id`. |

## 2. Variables que usa WhatsApp hoy

| Dato | Dónde vive | Notas |
|---|---|---|
| App ID | `META_APP_ID` (env) | Solo para la subida reanudable de imágenes de cabecera de plantillas (`src/lib/whatsapp/template-header-handle.ts`). |
| App Secret | `META_APP_SECRET` (env) | Firma del webhook (`src/lib/whatsapp/webhook-signature.ts`). Si falta, se rechaza todo (falla cerrado). |
| Token de acceso | `whatsapp_config.access_token` (BD, cifrado) | Uno por cuenta. AES-256-GCM con `ENCRYPTION_KEY` (`src/lib/whatsapp/encryption.ts`, formato `iv:ct:tag`; filas viejas CBC se migran solas). |
| phone_number_id | `whatsapp_config.phone_number_id` | Único en toda la tabla (migración 013). Es la llave con la que el webhook encuentra la cuenta. |
| WABA ID | `whatsapp_config.waba_id` | Plantillas, suscripción de la app. |
| Verify token | `whatsapp_config.verify_token` (BD, cifrado) | Por cuenta. La verificación GET del webhook lo compara contra todas las filas. No hay variable de entorno para WhatsApp. |
| Versión de Graph | Fija `v21.0` en `src/lib/whatsapp/meta-api.ts` y `templates/sync/route.ts` | Instagram y Messenger usan `META_GRAPH_VERSION` (v27.0). |
| Plantillas en seco | `WHATSAPP_TEMPLATES_DRY_RUN` | Pruebas. |
| `ENCRYPTION_KEY` | env | Cifra tokens de WhatsApp, Instagram, Messenger y Google. |

Ninguna variable de entorno guarda un token de WhatsApp: todos están en la base de datos, cifrados.

## 3. Webhook `/api/whatsapp/webhook`

Archivo: `src/app/api/whatsapp/webhook/route.ts`.

- **GET (verificación de Meta):** exige `hub.mode=subscribe`, `hub.challenge` y `hub.verify_token`. Descifra el `verify_token` de cada fila de `whatsapp_config` y responde el challenge si alguno coincide. Si no, 403.
- **POST (eventos):**
  1. Lee el cuerpo crudo y valida `x-hub-signature-256` con HMAC-SHA256 y `META_APP_SECRET` (comparación en tiempo constante). Firma inválida o secreto ausente → 401.
  2. Responde 200 enseguida y procesa en `after()`.
  3. Campos de plantillas (`message_template_status_update` y afines) → `handleTemplateWebhookChange`.
  4. `statuses` → `handleStatusUpdate` (escalera pending → sent → delivered → read, más los difundidos).
  5. `messages` → busca la cuenta por `value.metadata.phone_number_id`, descifra el token y llama a `processMessage`: contacto (por BSUID o teléfono), conversación, mensaje idempotente (índice único `conversation_id, message_id`), flujos, automatizaciones, IA (`dispatchInboundToAiReply`) y webhooks públicos.
- **No se procesan hoy:** `smb_message_echoes`, `smb_app_state_sync`, `history` (Coexistence) ni `account_update`. Llegarían, pasarían la firma y se ignorarían sin error.

## 4. Cómo se guarda cada número por negocio

- Tabla `whatsapp_config` (migración 001 y siguientes): `account_id` (único), `user_id` (quien la guardó, se usa como autor en inserts), `phone_number_id` (único), `waba_id`, `access_token` y `verify_token` cifrados, `connected`, datos de registro (migración 015: `registered_at`, `subscribed_apps_at`…), `mirror_inbound_media` (039).
- RLS: los miembros de la cuenta pueden leer y administrar su fila (017). El webhook usa el service role.
- Conexión: `POST /api/whatsapp/config` (owner/admin) → `verifyPhoneNumber`, opcionalmente `registerPhoneNumber` con PIN de 6 dígitos, y `subscribeWabaToApp` (`POST /{waba}/subscribed_apps`). `verify-registration` diagnostica con `GET /{waba}/subscribed_apps`.
- Lugares que descifran el token de la fila (todos leen `config.access_token`):
  `api/whatsapp/broadcast`, `config`, `config/verify-registration`, `media/[mediaId]`, `react`, `templates/submit`, `templates/sync`, `templates/[id]`, `webhook`, `lib/ai/media-resolve.ts`, `lib/automations/meta-send.ts`, `lib/flows/meta-send.ts`, `lib/whatsapp/broadcast-core.ts`, `broadcast-resume.ts`, `send-message.ts`.

## 5. Estado real en producción (consultas de solo lectura a Graph, 2026-11-29)

| Elemento | Valor |
|---|---|
| Filas en `whatsapp_config` | 1 (la cuenta propia), conectada, registrada y suscrita el 2026-10-04 |
| Número | +1 829-805-9191, nombre verificado "Sin Limite IA - Agent CRM", plataforma `CLOUD_API`, estado `CONNECTED`, calidad GREEN, `is_on_biz_app = false` (no es Coexistence) |
| WABA | `1540542357291038`, "Sin Limite IA - Agentes Sin Limite", propiedad del portafolio Infra 360 TI (`873082727468604`). Es el único número. |
| Apps suscritas a la WABA | **Solo `611267878454401`** (Agentes Sin Límite) |
| Token guardado | Usuario del sistema (`SYSTEM_USER`) de la app `611267878454401`, **no caduca**, válido. Permisos: `whatsapp_business_management`, `whatsapp_business_messaging`, `business_management`, `whatsapp_business_manage_events`, `manage_app_solution`. |
| Último mensaje entrante | 2026-11-20 |

Conclusión: la migración del número propio a la app nueva **ya está hecha de hecho**. Lo que falta es formalizarlo (modo "directo" documentado, firma con las dos apps durante la transición por si algún webhook todavía sale de la vieja, y el script de verificación).

## 6. Qué depende de la app vieja

- Código: ninguna referencia a `1686036882462374`.
- Variables: ninguna. `META_APP_ID`/`META_APP_SECRET` ya son de la app nueva (Instagram y Messenger también las usan).
- WABA: no está suscrita a la app vieja.
- Riesgo pendiente: si en el panel de la app vieja sigue configurado un webhook de WhatsApp apuntando a esta URL, sus envíos llegarían firmados con el secreto viejo y hoy se rechazarían con 401 (no rompe nada, solo genera errores en el panel de esa app). La fase 2 permite aceptar ese secreto temporalmente con `WHATSAPP_USE_LEGACY_APP`.
- No se pudo leer la configuración de webhooks de la app nueva con `.env` local: el `META_APP_SECRET` local no coincide con ninguna de las dos apps (el de producción sí debe coincidir con la nueva, porque los webhooks de WhatsApp, Instagram y Messenger se aceptan). Revisar en el panel: WhatsApp → Configuración → Webhook.

## 7. Huecos para ser Tech Provider

1. No hay Embedded Signup: cada cliente tendría que crear su propio token y pegarlo.
2. El verify token del webhook es por fila; con Embedded Signup el webhook es uno solo de la app, así que hace falta un verify token de app (`META_WEBHOOK_VERIFY_TOKEN`, que Messenger ya usa).
3. No hay Coexistence: los mensajes que el dueño escribe en la app WhatsApp Business no llegarían a la bandeja, y la IA podría contestar encima.
4. No hay aviso del método de pago (obligatorio para Tech Providers: lo pone el cliente en WhatsApp Manager).
5. La versión de Graph de WhatsApp está fija en v21.0. (Corregido el 2026-11-29: ahora usa v27.0 vía `whatsappGraphVersion()`; `WHATSAPP_GRAPH_VERSION=v21.0` la revierte.)
