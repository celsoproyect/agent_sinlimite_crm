# Instructions for reviewers

Paste this into App Review → "Instructions for reviewers". Replace `<PASSWORD>` with the real password **only in Meta's form**, never in this repository.

---

**Agentes Sin Límite** is a CRM for small businesses, owned by Infra 360 TI SRL. Each business connects its own Instagram professional account and Facebook Page. Customer messages and comments arrive in a shared inbox, where the business's AI agent and its human team answer them.

### 1. Sign in

- URL: https://app.crm.agentesinlimite.com/login
- Email: `reviewer@agentesinlimite.com`
- Password: `<PASSWORD>`

The account "Demo Reviewer – Agentes Sin Límite" has the Instagram and Messenger channels enabled and **no Meta account connected**. Please connect your own test accounts as described below. To switch the interface to English, use the language selector in the top bar.

### 2. Instagram (instagram_business_basic, instagram_business_manage_messages, instagram_business_manage_comments)

1. Open **Channels** in the left menu. The **Instagram** card lists each permission we request and why.
2. Click **Connect Instagram** and log in with an Instagram professional (business or creator) test account. The card then shows the connected @username and picture.
3. Open **Instagram** in the left menu → **Posts** to see the account's posts.
4. **Messages:** from a second Instagram account, send a DM to the connected account. The conversation appears in **Messages** with an Instagram badge, and the AI agent replies. Type a reply yourself from the composer: it is delivered, and the banner above the chat shows "AI assistant is paused here" ("Resume AI" turns it back on).
5. **Comments:** in **Instagram → Keywords**, create a rule (for example keyword `price`, a public reply and a private message) and switch it on. Comment `price` on one of the connected account's posts from the second account: you get the public reply and the private message. The comment and the actions taken show up in **Instagram → Comments**.

### 3. Facebook Messenger (pages_show_list, business_management, pages_manage_metadata, pages_messaging)

1. In **Channels**, find the **Facebook Messenger** card (it lists each permission and why) and click **Connect with Facebook**.
2. Complete Facebook Login for Business and grant access to a test Page. If you manage several Pages, the CRM asks you to pick one (**Connect this one**). The card then shows the Page's name and picture. At that moment the CRM subscribes the Page to our webhook (`pages_manage_metadata`).
3. From another Facebook account with a role in the app, message the Page in Messenger. The conversation appears in **Messages** with a Messenger badge, and the AI agent replies (you'll see "seen" and "typing…" first).
4. Reply yourself from the inbox: the message is delivered and the AI pauses on that conversation.

### 4. Human Agent

The AI agent and automations only reply within 24 hours of the customer's last message. After that, only a person on the business's team can reply from the inbox, for up to 7 days, and those messages are sent with the `HUMAN_AGENT` tag. To test it, wait more than 24 hours after the customer's last message (or use the conversation shown in our video), then reply from the inbox. Beyond 7 days the CRM refuses the send and explains that the customer has to write first.

### 5. Disconnecting and data deletion

**Disconnect** on either card deletes the access token immediately, unsubscribes the webhooks and deletes the data received from that channel within 30 days. Deauthorize and data-deletion callbacks are implemented for both products, with a status page at `https://app.crm.agentesinlimite.com/data-deletion?code=…`.

- Privacy policy: https://agentesinlimite.com/privacidad.html
- Data deletion instructions: https://agentesinlimite.com/eliminacion-datos.html

If anything doesn't work as described, please contact us through the app's contact email and we'll fix it quickly.
