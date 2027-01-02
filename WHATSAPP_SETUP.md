# WhatsApp Lead Automation — Setup Guide

This wires up the full loop: **Meta ad / sheet → lead created → WhatsApp asks for the
résumé → candidate uploads it with their private link → it's attached to that application
and analyzed.**

The code is already built. Nothing runs until the steps below are done, because the
integration self-disables when unconfigured.

There are **three intake paths** (all feed the same pipeline):
- **Auto:** Meta Lead Ads are polled every ~5 min (see the Integrations panel).
- **Auto:** a linked **Google Sheet** is read every ~2 min (section 6).
- **Manual:** **Upload → "Import leads from a sheet"** — upload a `.csv` of leads.

The résumé comes back through the **private upload link** in the message, or as a file in the
chat. A phone number does not prove who sent a file, so chat files wait on the **Leads** page
until a recruiter opens each one and chooses whose it is.

---

## 1. Prerequisites (on Meta's side)

You need a **Meta Business account** with:
1. A **Meta app** (developer.facebook.com → My Apps → Create App → "Business").
2. **WhatsApp** added to the app (App dashboard → Add Product → WhatsApp).
3. A **WhatsApp sender number** (the test number Meta gives you is fine to start).
4. A **permanent access token** — create a **System User** (business.facebook.com →
   Business Settings → System Users), assign the app + WhatsApp asset, and generate a
   token with `whatsapp_business_messaging` + `whatsapp_business_management`. (The temp
   token in the app dashboard expires in 24h — only use it for a first test.)

You'll collect **four values**:

| Value | Where to find it |
|-------|------------------|
| **Access token** | System User token (above) |
| **Phone number ID** | App → WhatsApp → API Setup → "Phone number ID" |
| **App secret** | App → Settings → Basic → "App Secret" |
| **Verify token** | A random string **you invent** (e.g. `openssl rand -hex 16`) — you'll paste the same value into Meta and into Settings |

---

## 2. Create the message template (for first contact)

Because we message the candidate **before** they've written to us, Meta requires a
**pre-approved template**. Create one under App → WhatsApp → Message Templates (or in
WhatsApp Manager):

- **Category:** Utility (Meta may change it)
- **Language:** English (US). The app always sends `en_US`.
- **Variables:** type **Number**
- **Body** — must have exactly **three** `{{ }}` variables in this order
  (`{{1}}` greeting, always “there”, `{{2}}` job title, `{{3}}` upload link):

  > Hello {{1}}, this is the Parakkat Jewels recruitment team. You applied for the
  > **{{2}}** position, and we need your résumé to review your application. Please
  > upload it (PDF or Word) using this private link: {{3}} This is an automated message.

Submit it and wait for **Approved**. Note the **template name** (e.g. `resume_request`).

---

## 3. Enter everything in the app

Go to **Settings → Integrations** (Admin only) → **WhatsApp resume request**:

- **WhatsApp access token** → your System User token
- **Phone number ID** → from API Setup
- **Approved template name** → e.g. `resume_request`
- **Webhook verify token** → the random string you invented
- **App secret** → from App → Settings → Basic
- **Graph API version** (in the Meta section above it) → `v25.0`. The default, `v21.0`,
  expires on 21 January 2027.

Save. The status should read **"Ready"** (outbound) once token + phone ID + template are set.

**If Meta shows the number as Pending:** save the token and phone number ID, leave the template
name blank so nothing can be sent yet, then choose a 6-digit PIN under **Activate number**. Keep
the PIN safe: Meta asks for it if the number is ever registered again. It is not stored here.

---

## 4. Subscribe the inbound webhook

Copy the **Callback URL** shown in that same panel:

```
<your-api-domain>/api/public/whatsapp/webhook
```

In Meta: App → **WhatsApp → Configuration → Webhook → Edit**:
- **Callback URL:** the URL above
- **Verify token:** the same string you entered in Settings
- Click **Verify and save** (Meta calls the URL; a match returns the challenge → verified).
- Under **Webhook fields**, **subscribe to `messages`**.

**Publish the app** (App dashboard → Publish), otherwise Meta sends only test events.

Then click **Connect replies** in **Settings → Integrations**. It subscribes the app to the
account the number is in, which Meta only offers through its API. Without it, real replies never
arrive, even if the dashboard's **Test** button works. If Meta refuses, give the system user full
access to the Messaging account and the app in Business Settings, then create a new token.
Businesses using their own number report that this works without App Review.

The panel's **"Inbound ready"** badge lights up once the verify token + app secret are saved.

---

## 5. Test the whole loop

1. Add your own WhatsApp number as a recipient on Meta's test number (API Setup → "To").
2. In the app: **Upload → Import leads from a sheet** → pick a job → upload a one-row CSV:
   ```csv
   Name,Email,Phone
   Test Me,test@you.com,<your number in full international form, e.g. 919876543210>
   ```
3. You should receive the template message on WhatsApp.
4. **Open the link in it and upload a PDF résumé.** Then send a PDF in the chat: the bot
   should confirm it, and the file should appear on the **Leads** page for you to check.
5. The candidate in the app now has the uploaded résumé, with analysis **queued**.

---

The bot does not hold conversations. It introduces itself and asks for the résumé. If someone
sends a file, it confirms that the file arrived. Other messages get no reply.

## 6. Live Google Sheet

1. In [Google Cloud](https://console.cloud.google.com), create a project and enable the **Google Sheets API**.
2. Create a **service account** (no roles needed), then **Keys → Add key → JSON**.
3. Paste the whole JSON file into **Settings → Integrations → Google Sheet leads**.
4. Share your sheet as **Viewer** with the service account email shown there.
5. Choose the job, paste the sheet link (open the right tab first) and click **Link sheet**.

The first row needs headings, with at least a **Phone** or **Email** column. Rows already in
the sheet are imported without messaging anyone. New rows get the WhatsApp résumé request.
To message the older ones, use **Leads → Send requests**. Use one intake per ad: if a sheet
receives the same leads as Meta Lead Ads polling, link only one of them.

**Keep the sheet's ID column** (Meta exports call it `id`). It is how a row is recognised next
time. Without one, editing a row makes it a new record, held for review.

**Held for review:** a lead is stored but not messaged when its name or phone is missing, or its
phone or email is also on another record. Matching details never prove two records are one
person, so nothing is merged or dropped. Check the lead, then use **Resend** on the Leads page.

## 7. Video interview invites

1. Create a second template (Utility) with exactly three body variables, in this order:

   > Hi {{1}}, thank you for applying for **{{2}}** at Parakkat Jewels. Please complete your
   > short video interview here: {{3}} You need a phone or laptop with a camera. The link
   > can be started only once.

2. Once approved, enter its name in **Settings → Integrations → AI video interviews**. Without
   it, invites go by email only.
3. Scoring needs speech-to-text. If your main AI key is not OpenAI or Gemini, add one there.
4. In each job, open **Edit → AI video interview** to turn on automatic invites and set the
   minimum score and questions. Or use **Video Interviews → Invite top N**.

5. Optional thank-you: create a third template (Utility) with exactly two body variables,
   {{1}} greeting and {{2}} role, and enter its name in the same place. It goes out once, within
   a few minutes, to people who finish every question. It must not promise a result.

Take one interview yourself on an Android phone and an iPhone before inviting candidates.

---

## How matching works (so you can reason about it)

- **WhatsApp messages are never matched to a candidate.** Numbers can be shared, reassigned or
  spoofed, and Meta's signature only proves that Meta delivered the message.
- A file sent in the chat is stored privately and linked to nobody. A recruiter opens it on the
  **Leads** page and chooses the application. Only then is it sent to AI. Every sender gets the
  same reply, so it does not reveal whether a number belongs to an applicant.
- Limits: 10 MB a file, 5 files a day per number and 300 a day in total. The file's contents must
  be a PDF, Word, RTF or image file; Word files with macros are refused. There is no virus scan.
- **Not covered by “Delete this person” or automatic retention:** files still waiting to be
  checked. Check or delete them by hand.
- Messages for any other number in the business are ignored (the Phone number ID must match).
- The upload link belongs to one application and works once. It shows who *holds the link*, not
  who they are, so check identity in person or by document before hiring.
- Messages and link pages show the role but no name.
- The webhook is authenticated by Meta's **`X-Hub-Signature-256` HMAC** (your App Secret);
  forged/unsigned calls are rejected.

## Gotchas

- **`RUN_WORKER` must not be `false`** unless you run a separate `npm run worker` — the
  worker is what analyzes résumés *and* polls Meta leads.
- Leads imported **before** WhatsApp is configured don't get a message retroactively
  (use **Leads → Send requests** once it is configured).
- The **24-hour window:** our reply is free-form and only allowed because the
  candidate just messaged us. First contact always needs the approved template.
