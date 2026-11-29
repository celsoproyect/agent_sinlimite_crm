# Guion de los videos para App Review

Un video por permiso o grupo de permisos (los ids coinciden con `PERMISOS.md` y `CONFIG_META.md`). Meta rechaza los videos que no muestran **el permiso en uso de principio a fin**, así que cada video sigue la misma regla:

- **Idioma**: la interfaz en **inglés**. Cambia el idioma con el selector del encabezado (`LocaleSwitcher`) antes de grabar.
- **Inicio**: graba desde el login del CRM (`https://app.crm.agentesinlimite.com/login`) con la cuenta demo (`scripts/seed-meta-reviewer.mjs`).
- **Calidad**: 1080p, sin cortes en los pasos de OAuth, cursor visible. Sin música. Subtítulos o un texto breve en pantalla en inglés en cada paso.
- **Cuentas**: solo de prueba (con rol en la app). Nunca datos de clientes reales.
- **Duración**: de 1 a 3 minutos cada uno.
- **Formato**: dos ventanas lado a lado. A la izquierda el CRM; a la derecha la app de Instagram o Messenger del "cliente" (otra cuenta de prueba, en el navegador o en un teléfono reflejado).

Antes de grabar:

- las migraciones 085 y 086 aplicadas y las variables en Dokploy;
- en la cuenta demo, los módulos `instagram`, `instagram_comments`, `messenger`, `facebook_comments` y `whatsapp_embedded_signup` encendidos;
- un prompt del agente de IA guardado (Settings → AI agent);
- para IG-3 y FB-3, un PDF pequeño a mano (por ejemplo `price-list.pdf`) y una publicación de prueba en cada cuenta, con un texto como *"New haircut prices – comment PRICE"*. La regla se crea dentro del video;
- para FB-3, la página conectada **después** de este cambio (si se conectó antes, desconéctala y vuelve a conectarla para que se suscriba a `feed`).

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

## IG-3 · `instagram_business_manage_comments` (+ `instagram_business_manage_messages` para la respuesta privada)

Muestra todo el recorrido: crear la regla → comentario → **un** DM con botón → toque → enlace y PDF → bandeja.

1. **Instagram → Keywords → New rule**. Que se vea cada campo mientras lo llenas:
   - **Name**: `Price list`. **Channel**: `Instagram`.
   - **All posts** apagado → toca la publicación de prueba (queda marcada).
   - **Keywords**: `price, prices`.
   - **Public replies**: `Done, {{username}}! Check your DMs 📩`.
   - **Send a button first** encendido. **Opening message**: *"Hi! 👋 Thanks for your comment. Tap the button and I'll send you the price list."* **Button text**: `Send me the prices`.
   - **Content**: *"Here's our price list:"* · **Link**: `https://agentesinlimite.com` · **File**: sube `price-list.pdf`.
   - Guarda y enciende la regla.
2. Desde la cuenta "cliente" (derecha), comenta *"PRICE please"* en esa publicación.
3. En el teléfono del cliente:
   - aparece la respuesta pública bajo el comentario;
   - llega **un solo** mensaje privado con el botón **"Send me the prices"**;
   - muestra unos segundos que no llega nada más mientras no toque.
4. El cliente toca el botón: llegan el texto con el enlace y el PDF.
5. En el CRM:
   - en **Messages** aparece la conversación de Instagram con el mensaje privado, el toque y el contenido enviado;
   - en **Instagram → Comments** aparece el comentario con la regla "Price list" y el estado **delivered**.
6. Texto en pantalla: *"One private reply per comment, within 7 days. Content only after the person answers. Our own comments are ignored."*
7. Opcional: **AI & automation** → muestra que la IA de comentarios está apagada por defecto.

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

## FB-3 · `pages_read_engagement`, `pages_manage_engagement`, `pages_messaging` (respuesta privada a comentarios)

El mismo recorrido que IG-3, en una publicación de la página de Facebook, más la respuesta pública opcional.

1. **Instagram → Posts → Sync**: aparecen las publicaciones de la página con la insignia azul **Facebook** (`pages_read_engagement`).
2. **Keywords → New rule**:
   - **Name**: `Price list FB`. **Channel**: `Facebook`. **All posts** apagado → toca la publicación de prueba de la página.
   - **Keywords**: `price`.
   - **Public replies**: `Thanks, {{username}}! We sent you the prices by message 📩`.
   - Enciende **Also reply publicly on Facebook** y muestra el texto de ayuda: está apagado por defecto (`pages_manage_engagement`).
   - Botón, apertura, contenido, enlace y PDF como en IG-3. Guarda y enciende la regla.
3. Desde la cuenta "cliente" de Facebook (con rol en la app), comenta *"price?"* en esa publicación.
4. En Facebook (cliente):
   - aparece la respuesta pública de la página bajo el comentario, con su nombre de pila;
   - en Messenger llega **un solo** mensaje de la página con el botón **"Send me the prices"** (`pages_messaging`, `recipient.comment_id`).
5. El cliente toca el botón: llegan el texto con el enlace y el PDF.
6. En el CRM:
   - en **Messages** aparece la conversación con la insignia de Messenger;
   - en **Instagram → Comments** aparece el comentario marcado **Facebook**, con la regla y el estado **delivered**.
7. Opcional: apaga **Also reply publicly on Facebook**, comenta de nuevo con otra cuenta de prueba y muestra que solo llega el mensaje privado, sin respuesta pública.
8. Texto en pantalla: *"New comments only (no edits or reactions). The Page's own comments are ignored. One private reply per comment, within 7 days."*

## HA-1 · Human Agent

Meta pide ver una respuesta **de una persona** pasadas 24 horas. Para grabar:

1. Prepara una conversación de Messenger (y otra de Instagram si quieres cubrir ambas) cuyo último mensaje del cliente tenga **más de 24 horas y menos de 7 días**. Escríbele a la página el día anterior.
2. En la tarjeta de Channels muestra la nota de la ventana: *"The AI agent and automations only reply within 24 hours… A person on your team can reply up to 7 days later (human agent tag)."*
3. En el CRM abre esa conversación y escribe la respuesta a mano: *"Sorry for the delay, here's your quote…"*. Se envía.
4. En el teléfono del cliente llega la respuesta.
5. Explica en pantalla: la IA no respondió después de 24 horas; solo una persona puede hacerlo, con la etiqueta `HUMAN_AGENT`, hasta 7 días.

## WA-1 · `whatsapp_business_management`, `whatsapp_business_messaging` (Embedded Signup)

Antes de grabar: la migración 087, `META_WA_ES_CONFIG_ID` en Dokploy, el módulo `whatsapp_embedded_signup` encendido en la cuenta demo, y un número de prueba que no esté en ninguna app de WhatsApp (o, para la variante Coexistence, un teléfono con la app WhatsApp Business 2.24.17 o más reciente).

1. Login en el CRM con la cuenta demo, interfaz en inglés.
2. **Channels → WhatsApp**. Muestra la tarjeta **Connect WhatsApp** y el aviso **Add a payment method in Meta**.
3. Elige **New number**, escribe un PIN de 6 dígitos y pulsa **Connect WhatsApp**.
4. En la ventana de Meta, sin cortes:
   - inicia sesión con la cuenta de Facebook de prueba;
   - elige o crea el portafolio y la cuenta de WhatsApp Business;
   - agrega el número, verifica el código por SMS;
   - acepta los permisos `whatsapp_business_management` y `whatsapp_business_messaging`.
5. La ventana se cierra y el CRM muestra **WhatsApp connected**, el número y "automatic connection".
6. Texto en pantalla: *"The code is exchanged on our server; the token is stored encrypted and never reaches the browser. Our app is subscribed to the business's WhatsApp account and the number is registered with the PIN."*
7. Variante Coexistence (opcional, segundo video o segunda parte): elige **My WhatsApp Business app**, escanea el QR desde la app del teléfono y acepta compartir el historial. Muestra en **Inbox** los chats importados y, desde el teléfono, responde a un cliente: la respuesta aparece en la bandeja y el banner dice que la IA está en pausa en ese chat.

## WA-2 · `whatsapp_business_management` (plantillas) + `whatsapp_business_messaging` (mensajes)

1. Con el número conectado en WA-1, abre **Templates → New template**.
2. Crea una plantilla de utilidad, por ejemplo `appointment_reminder`: *"Hi {{1}}, this is a reminder of your appointment on {{2}}."* Envíala a revisión.
3. Muestra el estado **Pending** y, cuando llegue el webhook `message_template_status_update`, **Approved** (si tarda, corta y retoma en el mismo plano; di en pantalla que se esperó la aprobación de Meta).
4. Envía la plantilla a un contacto de prueba desde su conversación (fuera de la ventana de 24 h). Muestra el mensaje en el teléfono del cliente.
5. Desde el teléfono del cliente, responde *"Can I move it to Friday at 10?"*. El mensaje entra en la bandeja y el agente de IA responde dentro de la ventana de 24 h. Muestra la respuesta en el teléfono.
6. Responde a mano desde la bandeja y muestra que llega.
7. Texto en pantalla: *"Templates are only used to reach a customer outside the 24-hour window. Inside it, the AI agent and the team reply normally."*

## Datos y desconexión (opcional, refuerza todos los permisos)

1. **Channels → Instagram / Facebook Messenger → Disconnect**: confirma el diálogo y muestra el mensaje de que el token se borra al instante y los datos en 30 días.
2. Abre `https://agentesinlimite.com/privacidad.html` y `https://agentesinlimite.com/eliminacion-datos.html`.
