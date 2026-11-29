# Instructions for reviewers

Paste this into App Review → "Instructions for reviewers". Replace `<PASSWORD>` with the real password **only in Meta's form**, never in this repository.

---

**Agentes Sin Límite** is a CRM for small businesses, owned by Infra 360 TI SRL. Each business connects its own WhatsApp Business account, Instagram professional account and Facebook Page. Customer messages and comments arrive in a shared inbox, where the business's AI agent and its human team answer them.

### 1. Sign in

- URL: https://app.crm.agentesinlimite.com/login
- Email: `reviewer@agentesinlimite.com`
- Password: `<PASSWORD>`

The account "Demo Reviewer – Agentes Sin Límite" has the WhatsApp, Instagram and Messenger channels and the comment automation for Instagram and Facebook enabled, and **no Meta account connected**. Please connect your own test accounts as described below. To switch the interface to English, use the language selector in the top bar.

### 2. Instagram (instagram_business_basic, instagram_business_manage_messages, instagram_business_manage_comments)

1. Open **Channels** in the left menu. The **Instagram** card lists each permission we request and why.
2. Click **Connect Instagram** and log in with an Instagram professional (business or creator) test account. The card then shows the connected @username and picture.
3. Open **Instagram** in the left menu → **Posts** to see the account's posts.
4. **Messages:** from a second Instagram account, send a DM to the connected account. The conversation appears in **Messages** with an Instagram badge, and the AI agent replies. Type a reply yourself from the composer: it is delivered, and the banner above the chat shows "AI assistant is paused here" ("Resume AI" turns it back on).
5. **Comments (keyword rule → one private reply):**
   1. Open **Instagram → Keywords → New rule** and fill it in:
      - **Channel:** Instagram;
      - turn **All posts** off and tap one of the connected account's posts;
      - **Keywords:** `price`;
      - **Public replies:** `Done, {{username}}! Check your DMs`;
      - **Send a button first:** on, with button text `Send me the prices`;
      - **Content:** `Here's our price list`, plus a link and, optionally, a small PDF.
      Save it and switch it on.
   2. From the second Instagram account, comment `price` on that post. You get the public reply and **exactly one** private message with the button. Nothing else arrives until you act.
   3. Tap the button (or reply to the message): the text, the link and the PDF arrive.
   4. The conversation appears in **Messages**, and the comment shows up in **Instagram → Comments** with the rule and the status "delivered". Commenting from the connected account itself does nothing, and so does a comment older than 7 days.

### 3. Facebook Messenger and Page comments (pages_show_list, business_management, pages_manage_metadata, pages_messaging, pages_read_engagement, pages_manage_engagement)

1. In **Channels**, find the **Facebook Messenger** card (it lists each permission and why) and click **Connect with Facebook**.
2. Complete Facebook Login for Business and grant access to a test Page. If you manage several Pages, the CRM asks you to pick one (**Connect this one**). The card then shows the Page's name and picture. At that moment the CRM subscribes the Page to our webhook (`pages_manage_metadata`).
3. From another Facebook account with a role in the app, message the Page in Messenger. The conversation appears in **Messages** with a Messenger badge, and the AI agent replies (you'll see "seen" and "typing…" first).
4. Reply yourself from the inbox: the message is delivered and the AI pauses on that conversation.
5. **Page comments (keyword rule → one private reply):**
   1. Publish a post on the test Page, for example "New prices – comment PRICE".
   2. In **Instagram → Posts**, press **Sync**: the Page's posts appear with a blue **Facebook** badge (`pages_read_engagement`).
   3. In **Keywords → New rule**, set **Channel** to **Facebook**, pick that post, use the keyword `price` and turn on the button, as in step 2.5.
   4. Optionally, turn on **Also reply publicly on Facebook** (off by default, `pages_manage_engagement`). Save and switch the rule on.
   5. From another Facebook account with a role in the app, comment `price` on the post. If you turned it on, the Page replies publicly under the comment. The commenter gets **exactly one** Messenger message from the Page with the button (`pages_messaging`, private reply with `recipient.comment_id`).
   6. Tap the button: the text, the link and the PDF arrive in Messenger.
   7. The conversation appears in **Messages** with a Messenger badge, and the comment in **Instagram → Comments**, marked Facebook.

   Only new comments trigger a rule. Edits, deletions, reactions and the Page's own comments are ignored.

### 4. WhatsApp (whatsapp_business_management, whatsapp_business_messaging)

1. Go to **Channels → WhatsApp** (first tab). The **Connect WhatsApp** card opens Meta's Embedded Signup.
2. Choose **New number**, type any 6-digit PIN (it becomes the number's two-step verification PIN) and press **Connect WhatsApp**. In Meta's window, sign in with your test Facebook account, pick or create a WhatsApp Business account and add a test number. If you prefer to keep a number on the WhatsApp Business app, choose **My WhatsApp Business app** instead and scan the QR code from the app (Coexistence; the number is not re-registered).
3. When the window closes, the card shows **WhatsApp connected** and the number. Our server exchanged the code for a token (stored encrypted), subscribed our app to your WhatsApp Business account and registered the number.
4. Write to that number from another phone. The message appears in **Inbox**, and the AI agent answers. Reply by hand from the inbox and check that it arrives.
5. **Templates → New template** creates a message template, which shows as approved or rejected when Meta reviews it. Approved templates can be sent from a conversation outside the 24-hour window.
6. With Coexistence, a reply you type in the WhatsApp Business app also appears in the inbox, and the AI stops answering that chat.

Each business pays Meta directly for its WhatsApp conversations; the card links to the help article on adding a payment method.

### 5. Human Agent

The AI agent and automations only reply within 24 hours of the customer's last message. After that, only a person on the business's team can reply from the inbox, for up to 7 days, and those messages are sent with the `HUMAN_AGENT` tag. To test it, wait more than 24 hours after the customer's last message (or use the conversation shown in our video), then reply from the inbox. Beyond 7 days the CRM refuses the send and explains that the customer has to write first.

### 6. Disconnecting and data deletion

**Disconnect** on either card deletes the access token immediately, unsubscribes the webhooks and deletes the data received from that channel within 30 days. Deauthorize and data-deletion callbacks are implemented for both products, with a status page at `https://app.crm.agentesinlimite.com/data-deletion?code=…`.

- Privacy policy: https://agentesinlimite.com/privacidad.html
- Data deletion instructions: https://agentesinlimite.com/eliminacion-datos.html

If anything doesn't work as described, please contact us through the app's contact email and we'll fix it quickly.
