# Configuración en el panel de Meta

App: **Agentes Sin Límite** · ID `611267878454401` · Titular: **Infra 360 TI SRL** (RNC 132956168)
CRM: `https://app.crm.agentesinlimite.com` · Web: `https://agentesinlimite.com`

Las secciones siguen el orden en que se configura. Los nombres de los menús son los de Meta for Developers en noviembre de 2026. Si Meta los mueve, busca el campo por su nombre.

---

## 0. Antes de empezar (en el CRM y el servidor)

1. **Migraciones 085 y 086**: pega `supabase/migrations/085_messenger.sql` y luego `supabase/migrations/086_facebook_comments.sql` en el SQL Editor de Supabase. La 084 ya está aplicada. Sin la 086, los comentarios de Facebook se ignoran.
2. **Variables en Dokploy** (ver `.env.example`; `docker-compose.yml` ya las reenvía):

   | Variable | Valor |
   |---|---|
   | `META_APP_ID` | `611267878454401` |
   | `META_APP_SECRET` | Configuración de la app → Básica → Clave secreta de la app |
   | `META_WEBHOOK_VERIFY_TOKEN` | Una cadena larga al azar (`openssl rand -hex 32`); la misma que pegas en el webhook de Messenger |
   | `META_FB_LOGIN_CONFIG_ID` | El ID de la configuración del paso 3 |
   | `META_GRAPH_VERSION` | `v27.0` (opcional; es el valor por defecto) |
   | `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET` | Instagram → Configuración de la API con inicio de sesión de Instagram. El secreto también firma los callbacks de desautorización y eliminación de Instagram |
   | `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` | Otra cadena al azar, la que pegas en el webhook de Instagram |
   | `ENCRYPTION_KEY` | La que ya existe. No la cambies: cifra los tokens de WhatsApp, Instagram y Messenger |
   | `NEXT_PUBLIC_SITE_URL` | `https://app.crm.agentesinlimite.com` |

3. **Despliega** la rama cuando la apruebes (este trabajo no hizo deploy ni merge).
4. **Módulos**: en Super admin → Módulos, enciende `Instagram`, `Comentarios de Instagram`, `Facebook Messenger` y **`Comentarios de Facebook`** (`facebook_comments`, nuevo, apagado por defecto) en la cuenta demo del revisor. El script `scripts/seed-meta-reviewer.mjs` ya los enciende todos (si lo ejecutaste antes de este cambio, ejecútalo de nuevo o enciende `facebook_comments` a mano).
5. No hay variables de entorno nuevas para los comentarios de Facebook: usan las mismas de Messenger.

## 1. Configuración de la app → Básica

| Campo | Valor |
|---|---|
| Dominios de la app | `agentesinlimite.com`, `app.crm.agentesinlimite.com` |
| URL de la política de privacidad | `https://agentesinlimite.com/privacidad.html` |
| URL de las condiciones del servicio | `https://agentesinlimite.com/terminos.html` |
| Eliminación de datos de usuario | "URL de devolución de llamada para la eliminación de datos": `https://app.crm.agentesinlimite.com/api/facebook/data-deletion` (o, si Meta pide instrucciones, `https://agentesinlimite.com/eliminacion-datos.html`) |
| Categoría | Negocios y páginas / Mensajería |
| Ícono | 1024×1024, el logo de Agentes Sin Límite |
| Correo de contacto | El de soporte de Infra 360 TI SRL |

Abajo, en **Verificación** y **Portafolio comercial**, la app debe pertenecer al portafolio de **Infra 360 TI SRL**, con la verificación del negocio completada y el dominio verificado (metaetiqueta `facebook-domain-verification`, ya publicada en 4f043f2).

## 2. Caso de uso: Instagram (API con inicio de sesión de Instagram)

Panel → Casos de uso → "Administrar mensajes y contenido en Instagram" → Configuración de la API con inicio de sesión de Instagram.

1. **Permisos**: `instagram_business_basic`, `instagram_business_manage_messages`, `instagram_business_manage_comments`.
2. **Webhooks**:
   - URL de devolución de llamada: `https://app.crm.agentesinlimite.com/api/instagram/webhook`
   - Token de verificación: el valor de `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`
   - Campos: `messages`, `messaging_postbacks`, `messaging_referral`, `comments`, `live_comments`. El CRM también los suscribe por cuenta al conectar.
3. **Configuración del inicio de sesión para empresas**:
   - URI de redirección de OAuth: `https://app.crm.agentesinlimite.com/api/integrations/instagram/callback`
   - URL de devolución de llamada para desautorizar: `https://app.crm.agentesinlimite.com/api/instagram/deauthorize`
   - URL de solicitud de eliminación de datos: `https://app.crm.agentesinlimite.com/api/instagram/data-deletion`

   Los dos callbacks reciben el `signed_request` de Meta y solo lo aceptan si está firmado con **`INSTAGRAM_APP_SECRET`** (la clave secreta de la app de Instagram de esta pantalla, no la de Configuración → Básica). Si esa variable falta en Dokploy, responden 400 y Meta marca el callback como fallido.

   | Callback | Qué hace | Respuesta |
   |---|---|---|
   | Desautorizar | Borra el token al instante y programa el borrado de los datos de Instagram a 30 días (se cancela si la misma cuenta se vuelve a conectar) | `{ "ok": true }` |
   | Eliminación de datos | Borra el token y purga en el momento conversaciones, mensajes, archivos, comentarios, publicaciones y contactos que solo vinieron de Instagram | `{ "url": "https://app.crm.agentesinlimite.com/data-deletion?code=IGD-…", "confirmation_code": "IGD-…" }` |

   La página de estado `https://app.crm.agentesinlimite.com/data-deletion?code=IGD-…` es pública (sin login) y muestra si el borrado está programado o completado. Los códigos de Messenger usan la misma página con prefijo `FBD-`.

## 3. Inicio de sesión con Facebook para empresas (Messenger)

Panel → Productos → Inicio de sesión con Facebook para empresas.

1. **Configuraciones → Crear configuración**:
   - Tipo de token: **Token de acceso de usuario**.
   - Activos: **Páginas**.
   - Permisos: `pages_show_list`, `pages_messaging`, `pages_manage_metadata`, `pages_read_engagement`, `pages_manage_engagement`, `business_management`.
     - `pages_read_engagement`: leer las publicaciones de la página y los comentarios nuevos (para aplicar las reglas de palabras clave).
     - `pages_manage_engagement`: publicar la respuesta pública opcional debajo de un comentario (`POST /{comment-id}/comments`).
   - Si la configuración ya existía, **edítala y agrega los dos permisos nuevos**; el ID no cambia.
   - Copia el **ID de configuración** a `META_FB_LOGIN_CONFIG_ID`. Sin él, el CRM pide esos mismos seis permisos como `scope` clásico.
2. **Configuración**:
   - URI de redireccionamiento de OAuth válidos: `https://app.crm.agentesinlimite.com/api/integrations/messenger/callback`
   - Inicio de sesión de OAuth web y de cliente: activados. Modo estricto para URI de redireccionamiento: activado.
   - URL de devolución de llamada para desautorizar: `https://app.crm.agentesinlimite.com/api/facebook/deauthorize`
   - URL de solicitud de eliminación de datos: `https://app.crm.agentesinlimite.com/api/facebook/data-deletion`

## 4. Caso de uso: Messenger

Panel → Casos de uso → "Interactuar con los clientes en Messenger de Meta" → Configuración de la API de Messenger.

1. **Webhooks** (objeto `page`):
   - URL de devolución de llamada: `https://app.crm.agentesinlimite.com/api/messenger/webhook`
   - Token de verificación: el valor de `META_WEBHOOK_VERIFY_TOKEN`
   - Campos: `messages`, `messaging_postbacks`, `message_echoes`, `message_reads`, `messaging_referrals` y **`feed`**. `feed` trae los comentarios nuevos de las publicaciones de la página; el CRM solo procesa `item = comment` con `verb = add` e ignora ediciones, borrados, reacciones y los comentarios de la propia página.
2. No generes tokens de página a mano: el CRM obtiene el de cada página al conectar y suscribe la página a esos campos (`POST /{page-id}/subscribed_apps`, incluido `feed`). **Las páginas conectadas antes de este cambio deben desconectarse y volver a conectarse** para que se suscriban a `feed` y el token traiga los permisos nuevos. Si Meta rechaza `feed`, la bandeja de Messenger se conecta igual, sin comentarios.
3. Recomendado: Configuración de la app → Avanzada → **"Requerir la clave secreta de la app"** activado. El CRM envía `appsecret_proof` en todas las llamadas de Messenger.

## 5. Cuentas y roles de prueba

1. Roles de la app → **Evaluadores / Testers**: agrega la cuenta de Facebook con la que vas a grabar y, en Instagram → Roles de Instagram, la cuenta profesional de Instagram de prueba (debe aceptar la invitación desde Instagram → Configuración → Apps y sitios web).
2. Crea una **página de Facebook de prueba** administrada por esa cuenta y vincúlala al portafolio de Infra 360 TI SRL.
3. Con la app en modo desarrollo, solo los usuarios con rol en la app pueden escribir a la página o a la cuenta de Instagram y recibir respuesta. Usa una segunda cuenta con rol de evaluador como "cliente".
4. Para el revisor: ejecuta `scripts/seed-meta-reviewer.mjs --confirm` desde tu PC con `META_REVIEWER_PASSWORD`. Crea la cuenta demo del CRM, sin ninguna cuenta de Meta conectada.

## 6. App Review

Panel → Revisión de la app → Permisos y funciones. Solicita **acceso avanzado** a:

| Permiso o función | Para qué (texto en `PERMISOS.md`) | Video (`SCREENCASTS.md`) |
|---|---|---|
| `instagram_business_basic` | Mostrar la cuenta conectada y sus publicaciones | IG-1 |
| `instagram_business_manage_messages` | DMs en la bandeja, respuestas de la IA y del equipo | IG-2 |
| `instagram_business_manage_comments` | Responder comentarios por palabra clave (respuesta pública y una respuesta privada) | IG-3 |
| `pages_show_list` | Elegir la página a conectar | FB-1 |
| `pages_manage_metadata` | Suscribir la página al webhook | FB-1 |
| `business_management` | Encontrar páginas del portafolio comercial | FB-1 |
| `pages_messaging` | Mensajes de Messenger en la bandeja y respuestas; respuesta privada a un comentario por palabra clave | FB-2, FB-3 |
| `pages_read_engagement` | Leer las publicaciones y los comentarios nuevos de la página para aplicar las reglas | FB-3 |
| `pages_manage_engagement` | Respuesta pública opcional debajo del comentario | FB-3 |
| **Human Agent** (función) | Respuesta de una persona entre 24 h y 7 días | HA-1 |

Opcional: **Business Asset User Profile Access** (nombre y foto del cliente de Messenger). Sin ese acceso el contacto queda como "Cliente de Messenger" hasta que el agente pregunte el nombre. No se pidió en esta entrega.

En "Instrucciones para el revisor" pega el contenido de `INSTRUCCIONES_REVISOR.md` con el correo y la contraseña reales de la cuenta demo. La contraseña solo va en el formulario de Meta, nunca en el repositorio.

Cuando lo aprueben: cambia la app a **modo en vivo** y, desde Super admin → Módulos, enciende Messenger, Instagram y, si lo contratan, Comentarios de Facebook en las cuentas de los clientes.
