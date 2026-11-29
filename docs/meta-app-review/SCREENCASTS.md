# Guion de los videos para App Review

Un video por permiso o grupo de permisos (los ids coinciden con `PERMISOS.md` y `CONFIG_META.md`). Meta rechaza los videos que no muestran **el permiso en uso de principio a fin**, así que cada video sigue la misma regla:

- **Idioma**: la interfaz en **inglés**. Cambia el idioma con el selector del encabezado (`LocaleSwitcher`) antes de grabar.
- **Inicio**: graba desde el login del CRM (`https://app.crm.agentesinlimite.com/login`) con la cuenta demo (`scripts/seed-meta-reviewer.mjs`).
- **Calidad**: 1080p, sin cortes en los pasos de OAuth, cursor visible. Sin música. Subtítulos o un texto breve en pantalla en inglés en cada paso.
- **Cuentas**: solo de prueba (con rol en la app). Nunca datos de clientes reales.
- **Duración**: de 1 a 3 minutos cada uno.
- **Formato**: dos ventanas lado a lado. A la izquierda el CRM; a la derecha la app de Instagram o Messenger del "cliente" (otra cuenta de prueba, en el navegador o en un teléfono reflejado).

Antes de grabar: migración 085 aplicada, variables en Dokploy, módulos `instagram` y `messenger` encendidos en la cuenta demo, un prompt del agente de IA guardado (Settings → AI agent) y, para IG-3, una regla de palabra clave creada.

---

## IG-1 · `instagram_business_basic`

1. Inicia sesión → **Channels** → tarjeta **Instagram**. Muestra la caja **"Which permissions it asks for, and why"** (cada permiso y para qué).
2. **Connect Instagram** → pantalla de instagram.com: inicia sesión con la cuenta profesional de prueba y acepta los permisos (que se vea la lista).
3. De vuelta en el CRM: la tarjeta muestra **@usuario**, nombre y foto (los datos que lee este permiso).
4. Abre **Instagram** en el menú → pestaña **Posts**: aparecen las publicaciones de la cuenta, con miniatura y texto.

## IG-2 · `instagram_business_manage_messages`

1. Desde la cuenta "cliente", envía un DM a la cuenta conectada: *"Hi, how much is the haircut?"*.
2. En el CRM, **Messages**: entra la conversación con la insignia de Instagram. Ábrela.
3. El agente de IA responde solo (se ve el mensaje en el CRM y llega al teléfono del cliente). Muestra el banner **"AI assistant is replying automatically"**.
4. Escribe una respuesta a mano desde el compositor y envíala: llega al cliente y el banner cambia a **"AI assistant is paused here"**.
5. Pulsa **Resume AI** para mostrar que el equipo controla cuándo vuelve la IA.

## IG-3 · `instagram_business_manage_comments`

1. **Instagram → Keywords**: muestra la regla (palabra "price", respuesta pública, mensaje privado).
2. Desde la cuenta "cliente", comenta *"price"* en una publicación de la cuenta conectada.
3. En Instagram (teléfono del cliente): aparece la respuesta pública bajo el comentario y llega el DM privado.
4. En el CRM, **Instagram → Comments**: el comentario aparece con la regla que lo atendió y las acciones hechas.
5. Opcional: **AI & automation** → muestra que la IA de comentarios está apagada por defecto y qué hace cuando se enciende.

## FB-1 · `pages_show_list`, `business_management`, `pages_manage_metadata`

1. **Channels** → tarjeta **Facebook Messenger** → muestra la caja de permisos.
2. **Connect with Facebook** → diálogo de Facebook Login for Business: inicia sesión con la cuenta de prueba, elige el portafolio y la **página de prueba**, y acepta los permisos (sin cortar).
3. Si la cuenta maneja varias páginas, el CRM muestra **"You manage several Pages. Pick the one to connect:"** → **Connect this one** (`pages_show_list`, `business_management`).
4. La tarjeta muestra el nombre y la foto de la página conectada.
5. Para `pages_manage_metadata`: explica en pantalla que, al conectar, el CRM suscribió la página al webhook. Pruébalo de inmediato enviando un mensaje (sigue en FB-2) o muestra en Meta Business Suite → Configuración → Apps conectadas que la app aparece.

## FB-2 · `pages_messaging`

1. Desde la cuenta "cliente", abre Messenger y escribe a la página: *"Do you have appointments tomorrow?"*.
2. En el CRM, **Messages**: entra la conversación con la insignia de Messenger.
3. El agente de IA responde (el cliente ve "visto" y "escribiendo…" y luego la respuesta). Si la respuesta trae botones, se ven como respuestas rápidas en Messenger.
4. Un miembro del equipo responde a mano desde la bandeja: llega al cliente y la IA se pausa en ese chat.
5. Opcional: responde desde Meta Business Suite y muestra que el mensaje aparece en el CRM y la IA queda en pausa.

## HA-1 · Human Agent

Meta pide ver una respuesta **de una persona** pasadas 24 horas. Para grabar:

1. Prepara una conversación de Messenger (y otra de Instagram si quieres cubrir ambas) cuyo último mensaje del cliente tenga **más de 24 horas y menos de 7 días**. Escríbele a la página el día anterior.
2. En la tarjeta de Channels muestra la nota de la ventana: *"The AI agent and automations only reply within 24 hours… A person on your team can reply up to 7 days later (human agent tag)."*
3. En el CRM abre esa conversación y escribe la respuesta a mano: *"Sorry for the delay, here's your quote…"*. Se envía.
4. En el teléfono del cliente llega la respuesta.
5. Explica en pantalla: la IA no respondió después de 24 horas; solo una persona puede hacerlo, con la etiqueta `HUMAN_AGENT`, hasta 7 días.

## Datos y desconexión (opcional, refuerza todos los permisos)

1. **Channels → Instagram / Facebook Messenger → Disconnect**: confirma el diálogo y muestra el mensaje de que el token se borra al instante y los datos en 30 días.
2. Abre `https://agentesinlimite.com/privacidad.html` y `https://agentesinlimite.com/eliminacion-datos.html`.
