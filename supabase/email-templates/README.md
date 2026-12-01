# Correos de autenticación (Supabase Auth)

Supabase envía los correos de registro, recuperar contraseña, etc. Estas
plantillas los ponen en español con la marca. Se pegan a mano en el panel:
el código no las usa.

## 1. SMTP propio (obligatorio para clientes reales)

El servidor de correo por defecto de Supabase (`noreply@mail.app.supabase.io`)
es solo para pruebas: **solo entrega a los correos del equipo del proyecto
Supabase** y apenas unos pocos por hora. Un cliente nuevo que se registra no
recibe la confirmación.

1. Crear una cuenta en un proveedor (Resend, Brevo o Amazon SES) y verificar
   el dominio `agentesinlimite.com` con los registros DNS que pida
   (SPF, DKIM y un DMARC `v=DMARC1; p=none;` como mínimo).
2. Supabase → Authentication → Emails → **SMTP Settings** → Enable custom SMTP:
   - Sender email: `no-reply@agentesinlimite.com`
   - Sender name: `Agentes Sin Límite`
   - Host / puerto (465 o 587) / usuario / contraseña: los del proveedor.
3. Authentication → **Rate Limits**: subir "emails sent per hour" (p. ej. 100).

## 2. Plantillas

Supabase → Authentication → Emails → **Templates**. En cada una, pegar el
asunto y el HTML completo del archivo:

| Plantilla en Supabase | Asunto | Archivo |
|---|---|---|
| Confirm signup | Confirma tu correo para activar tu cuenta | `confirm-signup.html` |
| Reset password | Restablece tu contraseña | `reset-password.html` |
| Magic link | Tu enlace para entrar | `magic-link.html` |
| Change email address | Confirma tu nuevo correo | `change-email.html` |
| Invite user | Te invitaron a Agentes Sin Límite | `invite.html` |
| Reauthentication | Tu código de verificación | `reauthentication.html` |

No cambiar `{{ .ConfirmationURL }}`, `{{ .Email }}`, `{{ .NewEmail }}` ni
`{{ .Token }}`: Supabase los reemplaza al enviar. El logo se carga desde
`https://agentesinlimite.com/logo.png`.

Authentication → URL Configuration debe tener el dominio de la app en
**Site URL** y `https://<dominio de la app>/auth/callback**` en Redirect URLs.
