# Permissions requested — use-case descriptions

App: **Agentes Sin Límite** (ID 611267878454401), owned by **Infra 360 TI SRL**.
Product: a multi-tenant CRM for small businesses at `https://app.crm.agentesinlimite.com`. Each business connects its own Instagram professional account and/or Facebook Page. Their customers' messages land in one shared inbox, where an AI agent (configured by the business) and the business's human team answer them.

Each section below can be pasted into the "How will your app use this permission?" field of App Review. The video ids refer to `SCREENCASTS.md`.

---

## Instagram API with Instagram Login

### instagram_business_basic — video IG-1

**How we use it.** After the business logs in with Instagram (Channels → Instagram → "Connect Instagram"), we read the professional account's id, username, name and profile picture to show which account is connected. We also read the account's media (id, caption, thumbnail, permalink) so that comments can be linked to the post they belong to in the Instagram page of the CRM ("Posts" tab).

**Why it is necessary.** Without it the business can't see which account is connected, and comment rules can't target a specific post.

**What we don't do.** We don't post, edit or delete content, and we don't read followers' data.

### instagram_business_manage_messages — video IG-2

**How we use it.** We subscribe the connected account to the `messages`, `messaging_postbacks` and `messaging_referral` webhooks. Each direct message from a customer creates or updates a conversation in the CRM inbox (marked with an Instagram badge). The business's AI agent answers within the 24-hour window using the Send API, and a person on the business's team can answer from the inbox. Quick replies (buttons) are sent as Instagram quick replies. When a person answers, the AI pauses on that conversation.

It also carries the **private reply to a comment by keyword** (`POST /me/messages` with `recipient.comment_id`): when a comment matches a rule the business created, we send that person **one** private message with a button (for example "Send me the link"). Nothing else is sent unless the person taps the button or writes back; only then, inside the 24-hour window that their answer opens, do we send the rule's content (a link, a PDF or a catalog item). That conversation then appears in the inbox.

**Why it is necessary.** Receiving and answering customer DMs is the core of the product.

**What we don't do.** We never message people who didn't write first. We don't send promotional messages outside the window, and we don't use message content to build profiles or for advertising.

### instagram_business_manage_comments — video IG-3

**How we use it.** We subscribe to `comments` and `live_comments`. When a comment matches a keyword rule the business created (Instagram → Keywords: keywords, one post / every post, public replies, private message with a button, content), we post the business's public reply (optional) and send the single private reply Meta allows, within 7 days of the comment. Our own account's comments are ignored, and each comment is processed once (a redelivered webhook sends nothing). Optionally, the AI classifies comments no rule caught (question, interest, complaint, spam…) and replies publicly or hides spam, following the business's settings. Every comment and action shows up in the "Comments" tab.

**Why it is necessary.** Businesses get most leads from comments like "price?" or "info". Answering them quickly, and moving the conversation to DM, is what they pay for.

**What we don't do.** We don't delete comments, and we don't reply to comments the business didn't set up a rule or AI action for.

### Human Agent (Instagram) — video HA-1

See "Human Agent" below. The same rule applies to Instagram DMs: a person on the team can answer from the inbox between 24 hours and 7 days after the customer's last message, tagged `HUMAN_AGENT`. The AI and automations never use the tag.

---

## Facebook Login for Business + Messenger Platform

The business clicks Channels → Facebook Messenger → "Connect with Facebook". Facebook Login for Business opens with our configuration. When the person manages several Pages, the CRM lists them and they pick one. Only one Page per CRM account is allowed, and a Page can only belong to one CRM account.

### pages_show_list — video FB-1

**How we use it.** To list the Pages the person granted during login (name, picture and whether their role can manage messages), so they can pick the Page to connect.

**Why it is necessary.** It is the only way to know which Pages the person manages and to get the Page access token for the one they choose.

### business_management — video FB-1

**How we use it.** Facebook Login for Business returns Pages owned by a business portfolio (Business Manager) only with this permission. We only use it to read the list of Pages the person granted at login.

**Why it is necessary.** Most of our customers' Pages belong to a business portfolio. Without it they can't connect them.

**What we don't do.** We don't read or change any other business asset, ad account or user.

### pages_manage_metadata — video FB-1

**How we use it.** Right after the Page is chosen, we call `POST /{page-id}/subscribed_apps` with the fields `messages`, `messaging_postbacks`, `message_echoes`, `message_reads`, `messaging_referrals` and `feed`, so the Page's Messenger conversations and the new comments on its posts reach the CRM. On disconnect we call `DELETE /{page-id}/subscribed_apps`.

**Why it is necessary.** Without the subscription no message or comment would ever reach the CRM.

### pages_messaging — video FB-2

**How we use it (video FB-3 for comments).** Each Messenger message to the Page creates or updates a conversation in the CRM inbox (marked with a Messenger badge). The business's AI agent answers within 24 hours through the Send API (`messaging_type: RESPONSE`), including quick replies and images/files from the business's catalog. The team answers from the same inbox. We send "seen" and "typing…" sender actions while the AI is working. Echoes of messages the Page sent from Meta Business Suite are saved in the conversation and pause the AI, so it never talks over a person.

It also sends the **private reply to a comment by keyword**: `POST /{page-id}/messages` with `recipient: { comment_id }` and the Page token. When a comment on the Page's posts matches a rule the business created, the person who commented gets **one** private message (a button template, for example "Send me the link"), within 7 days of the comment. Nothing else is sent unless they tap the button or write back; only then, inside the 24-hour window their answer opens, do we send the rule's content (a link, a PDF or a catalog item), and the conversation appears in the inbox.

**Why it is necessary.** Receiving and answering Page messages is the core of the Messenger integration, and businesses get many of their leads from comments like "price?" on their posts.

**What we don't do.** We don't start conversations, send broadcasts or send promotional messages outside the window. We never send more than one private reply per comment, and never to the Page's own comments. We never use message tags other than `HUMAN_AGENT`.

### pages_read_engagement — video FB-3

**How we use it.** To read the Page's posts (id, message, picture, permalink) in the CRM's Posts tab, so the business can create a keyword rule for one specific post, and to receive the new comments on those posts through the `feed` webhook (comment id, text, the commenter's page-scoped id and name, the post it belongs to, its time). We only process new comments (`verb: add`); edits, deletions, reactions and the Page's own comments are ignored.

**Why it is necessary.** Without it the CRM can't see which post a comment belongs to or match it against the business's rules.

**What we don't do.** We don't read the Page's insights, followers or ads, and we don't use comment content for profiling or advertising.

### pages_manage_engagement — video FB-3

**How we use it.** Only for the **optional** public reply under a comment (`POST /{comment-id}/comments`), when the business turned it on for that keyword rule. It is off by default. The reply is the text the business wrote (for example "Thanks, María! We sent you the details by message").

**Why it is necessary.** Many businesses want the public reply so other people see that the question was answered.

**What we don't do.** We don't hide, delete or like comments on Facebook, and we don't publish posts.

### Human Agent — video HA-1

**How we use it.** When more than 24 hours have passed since the customer's last message, the inbox still lets a **person** on the business's team reply for up to 7 days. Those replies are sent with `messaging_type: MESSAGE_TAG` and `tag: HUMAN_AGENT`. The CRM works out the window from the customer's last message before sending:

- under 24 h: a normal reply;
- 24 h to 7 days: human replies only, tagged `HUMAN_AGENT`;
- over 7 days: the CRM refuses the send before calling Meta and tells the person that the customer has to write first.

The AI agent, flows and automations never use the tag: they only reply within 24 hours. A person replying from the inbox pauses the AI on that conversation. The banner above the chat ("AI assistant is paused here" / "Resume AI") lets the team turn it back on.

**Why it is necessary.** Small businesses often can't answer a complex question (a quote, a delivery issue, an appointment change) the same day. Customers expect a person to come back to them, and the AI hands the conversation to the team precisely in those cases.

---

## WhatsApp Business Platform (Cloud API + Embedded Signup)

Agentes Sin Límite is a WhatsApp **Tech Provider**: each business connects its own WhatsApp Business account from **Channels → WhatsApp → Connect WhatsApp**, which opens Meta's Embedded Signup. Businesses pay Meta directly for their conversations; the CRM reminds them to add a payment method.

### whatsapp_business_management — videos WA-1, WA-2

**How we use it.** When a business finishes Embedded Signup, our server exchanges the returned code for a business integration token (server to server; the token is stored encrypted and never reaches the browser). With it we:

- read the WhatsApp Business account's phone numbers (`GET /{waba-id}/phone_numbers`) to show the connected number;
- subscribe our app to that account (`POST /{waba-id}/subscribed_apps`), so its messages reach the business's inbox;
- create, list and check the status of the business's message templates (Templates in the CRM), and receive `message_template_status_update` and `account_update` webhooks.

**Why it is necessary.** Without it a business would have to create a system user, copy ids and paste a token by hand. Embedded Signup with this permission lets a non-technical owner connect in a few clicks, and templates are the only way to message a customer outside the 24-hour window (appointment reminders, follow-ups).

### whatsapp_business_messaging — videos WA-1, WA-2

**How we use it.**

- **Registering a new number** (`POST /{phone-number-id}/register` with the PIN the business chose). A number that stays on the WhatsApp Business app (Coexistence) is never registered.
- **Receiving and sending messages.** Customer messages arrive by webhook in the shared inbox. The business's AI agent answers within the customer service window, and the team answers from the inbox. Read receipts and the typing indicator are sent when an agent opens a chat.
- **Coexistence.** For a number onboarded from the WhatsApp Business app, we request the one-time contacts and history sync (`POST /{phone-number-id}/smb_app_data`). We then receive `smb_message_echoes`, `smb_app_state_sync` and `history`. Replies the owner types on the phone appear in the inbox, and the AI stops answering that conversation, so it never talks over a person. Up to 180 days of history are imported as text only, without triggering the AI or automations, and only when the business chose to share it.

**Why it is necessary.** It is the core of the product: small businesses answer their customers on WhatsApp, and the CRM lets their AI agent and their team do it from one inbox, while the owner can keep using the WhatsApp Business app on the phone.

---

## Data handling (applies to every permission)

- Tokens are encrypted at rest (AES-256-GCM) and only readable by the server (Supabase service role, RLS on with no policies).
- Every webhook is verified with `X-Hub-Signature-256`, and OAuth uses a signed `state` bound to the account and user that started it.
- Error logs never contain message text: only Meta's status, code, subcode and `fbtrace_id`.
- Disconnecting deletes the token at once, unsubscribes the webhooks, and deletes the conversations, messages, files and contacts received from Instagram/Messenger within 30 days, unless the same account or Page is reconnected first.
- WhatsApp: one WhatsApp number per CRM account and one CRM account per number. Webhooks are routed by `phone_number_id`, so a business only ever sees its own conversations. Disconnecting WhatsApp deletes the stored token at once.
- Deauthorize and data-deletion callbacks (`signed_request`) purge the data and return a status URL with a confirmation code: `/data-deletion?code=…`.
- Privacy policy: `https://agentesinlimite.com/privacidad.html` · Data deletion: `https://agentesinlimite.com/eliminacion-datos.html`.
