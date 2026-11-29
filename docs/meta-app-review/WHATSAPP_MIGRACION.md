# Migración del número propio a la app "Agentes Sin Límite"

App de destino: **Agentes Sin Límite**, ID `611267878454401`, portafolio Infra 360 TI SRL.
Número: +1 829-805-9191 (phone_number_id `1206934512513251`, WABA `1540542357291038`).

## Punto de partida (auditoría del 2026-11-29)

La auditoría (`WHATSAPP_AUDITORIA.md`) encontró que **el número ya corre en la app nueva**:

- el token guardado en `whatsapp_config` es un token de usuario del sistema de la app `611267878454401` y no caduca;
- la WABA solo tiene suscrita esa app;
- nada del código ni de las variables menciona la app vieja `1686036882462374`.

Así que no hay que mover el número. Estos pasos **formalizan** la conexión directa (el token del sistema en una variable de entorno, no en la fila), comprueban que todo apunta a la app nueva y retiran la app vieja. Ninguno vuelve a registrar el número: no se pide PIN, no cambia el phone_number_id y no hay corte de servicio.

## Variables que intervienen

| Variable | Valor | Para qué |
|---|---|---|
| `META_APP_ID` | `611267878454401` | Ya está en producción. |
| `META_APP_SECRET` | App secret de esa app (Configuración → Básica) | Ya está; firma de webhooks. |
| `WHATSAPP_DIRECT_SYSTEM_TOKEN` | Token del usuario del sistema (no caduca) | Opcional. Si está, el número propio lo usa en lugar del token cifrado de su fila. |
| `WHATSAPP_DIRECT_PHONE_NUMBER_ID` | `1206934512513251` | El único número que usa ese token. |
| `WHATSAPP_DIRECT_WABA_ID` | `1540542357291038` | Lo usa el script para comprobar. |
| `WHATSAPP_USE_LEGACY_APP` | `true` durante la transición, luego `false` | Con `true` también se aceptan webhooks firmados con `WHATSAPP_LEGACY_APP_SECRET`. |
| `WHATSAPP_LEGACY_APP_SECRET` | App secret de la app vieja, **solo si** todavía manda webhooks | Vacío = no cambia nada. |

## Pasos, en orden

1. **Token del sistema** (Business Manager de Infra 360 TI → Configuración del negocio → Usuarios del sistema).
   - Si ya hay uno con acceso a la app `611267878454401` y a la WABA, se reutiliza (el que está en la fila lo es).
   - Si no, crear un usuario del sistema administrador, asignarle la app y la WABA (control total) y generar un token **sin caducidad** con `whatsapp_business_management` y `whatsapp_business_messaging`.
2. **Comprobar sin tocar nada**, desde un equipo de trabajo:
   ```
   META_APP_ID=611267878454401 META_APP_SECRET=… \
   WHATSAPP_DIRECT_SYSTEM_TOKEN=… \
   WHATSAPP_DIRECT_PHONE_NUMBER_ID=1206934512513251 WHATSAPP_DIRECT_WABA_ID=1540542357291038 \
   node scripts/whatsapp-migrate-own-number.mjs
   ```
   Debe decir: el token es de la app `611267878454401` y no caduca; el número está `CONNECTED`; y la app 611 está suscrita.
3. **Suscribir** (si el paso 2 no la mostraba, o para confirmarlo; es idempotente):
   `node scripts/whatsapp-migrate-own-number.mjs --confirm`.
   Hace `POST /{waba-id}/subscribed_apps` con el token nuevo y vuelve a leer la lista.
4. **Webhook de la app nueva** (developers.facebook.com → app 611 → WhatsApp → Configuración):
   - URL: `https://app.crm.agentesinlimite.com/api/whatsapp/webhook`.
   - Verify token: el valor de `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, o de `META_WEBHOOK_VERIFY_TOKEN` si la primera está vacía. El token de la fila del número también sirve.
   - Campos: `messages`, `message_template_status_update`, `message_template_quality_update`, `template_category_update`, `account_update` (más los de Coexistence, ver `CONFIG_META.md`).
5. **Variables en Dokploy:**
   - `WHATSAPP_DIRECT_SYSTEM_TOKEN`, `WHATSAPP_DIRECT_PHONE_NUMBER_ID`, `WHATSAPP_DIRECT_WABA_ID`;
   - `WHATSAPP_USE_LEGACY_APP=true`, más `WHATSAPP_LEGACY_APP_SECRET` solo si la app vieja todavía tiene un webhook de WhatsApp apuntando aquí.

   Después, el deploy.
6. **Probar en producción:**
   - un mensaje desde otro teléfono llega a la bandeja y la IA responde;
   - una respuesta desde la bandeja llega al teléfono;
   - Configuración → WhatsApp → "Verificar registro" muestra la app 611.
7. **Retirar la app vieja** (cuando el paso 6 lleve un día bien):
   - en la app `1686036882462374`, borrar el webhook de WhatsApp o desactivar sus campos;
   - si alguna vez se suscribió a la WABA, quitarla (`DELETE /{waba-id}/subscribed_apps` con un token de esa app);
   - en Dokploy: `WHATSAPP_USE_LEGACY_APP=false` y borrar `WHATSAPP_LEGACY_APP_SECRET`.
8. **Opcional:** cuando el modo directo lleve unos días funcionando, el token cifrado de la fila puede quedarse como está. Sirve de respaldo si se borra la variable.

Tiempo sin servicio esperado: **ninguno**. No se registra ni se desregistra el número, y la suscripción de la WABA cambia al instante. El deploy de Dokploy reemplaza el contenedor; durante esos segundos Meta reintenta los webhooks que fallen.

## Cómo revertir

| Qué falla | Qué hacer |
|---|---|
| Los envíos fallan con el token del entorno | Borrar `WHATSAPP_DIRECT_SYSTEM_TOKEN` (o `WHATSAPP_DIRECT_PHONE_NUMBER_ID`) y redeploy. El número vuelve a usar el token cifrado de su fila, como hoy. |
| Llegan webhooks con 401 firmados por la app vieja | `WHATSAPP_USE_LEGACY_APP=true` y `WHATSAPP_LEGACY_APP_SECRET=<secreto viejo>`, y redeploy. |
| Hay que volver del todo a la app vieja | Con un token de la app vieja: `POST /{waba-id}/subscribed_apps`. Guardar ese token en Configuración → WhatsApp, y poner `WHATSAPP_LEGACY_APP_SECRET` con `WHATSAPP_USE_LEGACY_APP=true`. No hace falta tocar el número. |

Ningún cambio de esta rama altera el comportamiento si las variables nuevas están vacías.
