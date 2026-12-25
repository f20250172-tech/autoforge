# WhatsApp

The site can send you alerts, send customers confirmations and order updates, and answer people who write to you on
WhatsApp. It starts in demo mode, where nothing is sent.

Prices, limits and menu names in this guide were checked in **December 2026**. Meta changes them often: when something
looks different, Meta's own pages are right.

- [Which connection?](#which-connection)
- [Demo mode](#demo-mode)
- [Meta Cloud API, step by step](#meta-cloud-api-step-by-step)
- [The 24-hour window and templates](#the-24-hour-window-and-templates)
- [What it costs](#what-it-costs)
- [Baileys](#baileys)
- [CallMeBot](#callmebot)
- [Permission to write to people](#permission-to-write-to-people)
- [What is sent where](#what-is-sent-where)
- [Who gets automatic answers](#who-gets-automatic-answers)
- [When something does not work](#when-something-does-not-work)

## Which connection?

| | Demo (`mock`) | Meta Cloud API (`cloud`) | Baileys (`baileys`) | CallMeBot (`callmebot`) |
|---|---|---|---|---|
| What it is | Messages are only shown in the admin page | WhatsApp's official interface for businesses | Unofficial: the site behaves like a linked WhatsApp Web | A free private service by one developer |
| Alerts to you | shown only | yes | yes | yes |
| Messages to customers | shown only | yes | yes | **no** |
| Answers customers, owner commands | simulator | yes | yes | **no** |
| Costs | free | 1,000 service messages a month per number are free; more, and every template, is billed | free | free, for personal use only |
| You need | nothing | Meta developer account, a public https address, a number that is not used in the WhatsApp app | a WhatsApp account on a phone, the package `baileys` | an API key; sign-up is sometimes closed |
| Risk | none | none when you follow the rules | **WhatsApp may ban the number** | no guarantee that it keeps working |
| Good for | trying things out | every real business | experiments with a spare number | alerts to yourself |

**Our advice:** start with the demo. For a real business use the Meta Cloud API. Never connect Baileys to a number that you
cannot afford to lose.

Even without any connection you can put your number into `business.whatsappNumber` in `site.config.json`. The site then
shows buttons that open a normal WhatsApp chat with you.

Everything below can be entered in the admin page under **Settings**, or in the file `.env`. A value in `.env` wins and locks
the field in the admin page. The names in capitals are those of `.env`.

## Demo mode

`WHATSAPP_DRIVER=mock`, or leave it empty. The admin page **WhatsApp** lists every message marked *simulated* and has a
simulator that plays a customer. See [Working with the admin page](ADMIN.md#the-whatsapp-simulator).

## Meta Cloud API, step by step

Allow about an hour. You need:

- a Facebook account and a phone with WhatsApp,
- the site running at a **public https address** ([docs/DEPLOY.md](DEPLOY.md)), with `PUBLIC_URL` set to it. Meta does not
  accept self-made certificates. A quick tunnel is good enough for a first test, but its address changes at every start and
  you would have to change it at Meta each time.

### 1. Create the app

1. Register as a developer at <https://developers.facebook.com/>.
2. Open <https://developers.facebook.com/apps> and choose **Create App**.
3. Enter a name and your e-mail address. As use case choose **Connect with customers through WhatsApp**.
4. Choose or create a business portfolio, then **Create app**.

### 2. Try it with the test number

1. Follow the quickstart to the page **API Setup** (**Start using the API**). Meta creates a free **test number** for you.
2. Under **To**, add your own number and confirm it with the code that arrives in WhatsApp. A test number can write to
   **at most 5 numbers**, and only to those on this list.
3. Choose **Generate access token**.
4. Copy three things: the **Phone number ID** (not the phone number), the **access token**, and the ID of the account that is
   shown there (*Messaging account ID*, called *WhatsApp Business Account ID* in older texts).

### 3. Get the app secret

In the menu of the app open **App settings > Basic** and copy the **App secret**. The site uses it to check that messages
really come from Meta. Without it, anybody who knows the address could send forged messages.

### 4. Enter everything in the site

| Setting | Value |
|---|---|
| `WHATSAPP_DRIVER` | `cloud` |
| `WA_CLOUD_PHONE_NUMBER_ID` | the Phone number ID |
| `WA_CLOUD_ACCESS_TOKEN` | the access token |
| `WA_CLOUD_APP_SECRET` | the app secret |
| `WA_CLOUD_VERIFY_TOKEN` | any long text you make up |
| `OWNER_WHATSAPP` | your own number with plus and country code, such as `+15550100200` |
| `WA_DEFAULT_COUNTRY` | the calling code of your country, digits only, such as `1` or `44`. See [below](#set-your-country) |

Restart the site if you used `.env`.

#### Set your country

Please set `WA_DEFAULT_COUNTRY` (**Country code for local numbers** in the settings), also when you use another connection. Most people type
their number the way they dial it at home, such as `(604) 555-0100`. With the default country the site completes it. Without
it the site cannot know which country is meant, so it **refuses** every number that does not begin with `+`, `00` or `011`
and asks for the country code. It never guesses: a wrong guess would send the order of your customer to a stranger. The same
is true for your own number.

| Somebody types | Without `WA_DEFAULT_COUNTRY` | With `WA_DEFAULT_COUNTRY=44` |
|---|---|---|
| `+44 7911 123456`, `0044 7911 123456` | accepted | accepted |
| `+44 07911 123456` (the zero is a common mistake) | accepted, without the zero | accepted, without the zero |
| `07911 123456` | refused, the site asks for the country code | accepted as `+44 7911 123456`; in a chat after the question "Is this your number?" |
| `06 12 34 56 7` or another length that your country does not have | refused | refused, the site asks for the country code |
| `tel:+44…`, or a number with an extension | refused, the message says why | refused, the message says why |

In a chat not every row of digits is a phone number. It counts with `+` or `00` in front, directly after words such as "call me on"
or "my number is", and in the answer to the question for a number. Sizes, times, prices, dates and numbers of invoices or
orders never count. When the country code is missing, the assistant completes the number, shows it and asks whether it is right;
nothing is sent there before the visitor has clearly said "yes". "Yes, but the last digit is 7" or "ok, wait" is no yes. After two
questions without a clear answer you get the request with the number as it was typed. The same happens with a number that the site
cannot use, for example because no country is set here: the visitor is asked once for the country code, and then the request goes
to you.

A number that begins with a country code nobody has is refused. In Russia, Kazakhstan, Ukraine, Belarus and Lithuania people may dial an 8
before a number; with the country code of one of them as default the site leaves it out: `8 (912) 345-67-89` becomes `+7 912 345 67 89`.

One mistake stays possible in the form: somebody from abroad leaves out the country code, and the number has a length that exists in
your country too. Then it is read as a number of your country.

### 5. Connect the webhook

The webhook is how Meta tells the site about new messages. Do step 4 first: the site must already know the verify token.

1. In the app dashboard open **Use cases > Connect with customers through WhatsApp > Customize > Configuration**. In apps made
   before December 2025 it is **WhatsApp > Configuration**.
2. **Callback URL:** the address of your site followed by `/webhooks/whatsapp`, for example
   `https://shop.example.com/webhooks/whatsapp`. The admin page shows it too.
3. **Verify token:** the text you made up.
4. Choose **Verify and save**. If Meta reports an error, see [below](#when-something-does-not-work).
5. In the list of webhook fields, **subscribe to `messages`**.
6. Connect your account to the app. This takes one command in a terminal; replace the two parts in capitals. In Windows
   PowerShell write `curl.exe` instead of `curl`.

   ```
   curl -X POST "https://graph.facebook.com/v27.0/MESSAGING-ACCOUNT-ID/subscribed_apps" -H "Authorization: Bearer ACCESS-TOKEN"
   ```

   The answer must be `{"success":true}`. Without this step you may receive test messages from the dashboard but no real
   ones.

### 6. Test

1. Write `help` from your own phone to the test number. The site answers with the list of commands.
2. In the admin page open **WhatsApp** and send a test message.

Now you have a working connection to at most 5 phones. For real customers continue.

### 7. Make the token last

The token from the API Setup page **expires within hours**. Create a lasting one:

1. Open <https://business.facebook.com/latest/settings> and go to **System users > Add**.
2. **Assign assets:** the app (*Manage app*) and the WhatsApp account (*Manage WhatsApp Business accounts*), both with full
   control.
3. **Generate token**, choose the app and tick `whatsapp_business_messaging`, `whatsapp_business_management` and
   `business_management`.
4. **Token expiration:** Meta recommends 60 days. Then put a reminder into your calendar and make a new token before that day,
   or WhatsApp stops working. Some businesses are also offered a token that never expires. It is more convenient, but
   whoever steals it can use it until you revoke it.
5. Enter the new token in the site.

### 8. Use your real number

1. Add the number on the API Setup page or in WhatsApp Manager. It must belong to you, be able to receive an SMS or a call,
   and **not be in use with WhatsApp**: a number that is used in the WhatsApp app has to be deleted there first. A new
   number is the easiest choice.
2. Copy its **new Phone number ID** into the site. The test number has a different one.
3. Add a payment method in the settings of the business portfolio. Without one, template messages from a real number are not
   possible and messages above the free amount are not delivered.
4. **Switch the app to Live mode (publish it).** In development mode Meta does not pass on all messages. It asks for an app
   icon, a **privacy policy URL** (use `https://YOUR-ADDRESS/privacy`, which this site already has) and a data deletion URL
   (the same page explains how people have their data deleted). Read the privacy page before you enter it here: it speaks
   for your business.
5. If the number belongs to another account than the test number, repeat the `subscribed_apps` command with the ID of that
   account.

## The 24-hour window and templates

When a person writes to you, you may answer freely for **24 hours**. Every new message from them starts the 24 hours again.
Outside this window WhatsApp only allows **templates**: texts that Meta approved before.

| Situation | What the site sends |
|---|---|
| Anna writes "Where is my order?", the site answers | free text |
| Anna wrote this morning; you set her order to "Ready" in the afternoon | free text |
| Anna wrote last week; you set her order to "Ready" | your **update template** |
| Anna only used the website form and never wrote on WhatsApp | your **update template** |
| A visitor starts a chat; you wrote `help` to the site two hours ago | free text |
| A visitor starts a chat; you have not written for a day | your **owner template** |

Without a template the message is marked *failed* in the admin page, with the reason. There are two ways around templates:

- The site shows customers a "continue on WhatsApp" button after an order (when `business.whatsappNumber` is set). As soon as
  they send that prepared message, the window is open.
- Write any command to the site once a day, and your own alerts arrive as free text.

A template has room for 1,000 characters. The site sends longer texts in several messages, and each of them is billed.

### Create the two templates

Open **WhatsApp Manager > Message templates > Create template**
(<https://business.facebook.com/latest/whatsapp_manager/message_templates>). The site fills in **exactly one variable**,
`{{1}}`, with the text of the message. A template must not begin or end with a variable, and needs enough text of its own.

**For customers**

- Category: *Utility*
- Name: `order_update`
- Language: *English*
- Body:

  ```
  Hello, there is news about your request or order:

  {{1}}

  You can reply to this message if you have a question.
  ```

- Example for `{{1}}`: `Maple & Oak Workshop: Your order ABCD-2345 is ready.`

**For yourself**

- Category: *Utility*
- Name: `website_alert`
- Language: *English*
- Body:

  ```
  Alert from your website:

  {{1}}

  Open the admin page to see the details.
  ```

- Example for `{{1}}`: `New order ABCD-2345, Dining tables, Customer: Anna`

The review can take up to 24 hours. Then enter in the site:

| Setting | Value |
|---|---|
| `WA_CLOUD_TEMPLATE_UPDATE` | `order_update` |
| `WA_CLOUD_TEMPLATE_OWNER` | `website_alert` |
| `WA_CLOUD_TEMPLATE_LANG` | the code of the language you chose: `en` for *English*, `en_US` for *English (US)* |

Good to know:

- Meta may approve a template as *Marketing* instead of *Utility*, which usually costs more. Look at the category after the
  approval. You can ask for another review.
- Inside a template WhatsApp allows no line breaks in the variable, so the site puts the message on one line.
- New businesses may write to 250 different people per 24 hours outside the window. The limit rises later.

## What it costs

Since **1 October 2026**:

- **Service messages** (free text inside the 24-hour window): the first **1,000 per month and phone number are free**. After
  that each delivered one is billed. The free amount does not carry over to the next month.
- **Templates:** every delivered template message is billed, also inside the window.
- The price depends on the country of the recipient and on the category. See Meta's
  [price list](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing).
- Without a payment method, free text beyond the free amount is **not delivered**.

The admin page **WhatsApp** counts this month's messages. Alerts to you count too. To save messages, leave the alert for new
visitors on *digest* and switch off alerts you do not need.

## Baileys

> **Read this first.** Baileys is not made or allowed by WhatsApp. It connects like WhatsApp Web. WhatsApp's rules forbid
> unofficial programs and automatic messages, and **the number can be banned without warning**, with all its chats and
> groups. Use a separate number that you can lose, never your main business number. The makers of this site cannot help
> with a banned number.

1. In the folder of the site run `npm install baileys`. The site accepts version 7.2.2 or newer; older ones have known
   security problems. With Docker, remove the `#` in front of `RUN npm install baileys` in the `Dockerfile` instead, and
   build again.
2. Set `WHATSAPP_DRIVER=baileys` and restart the site.
3. In the admin page open **WhatsApp**, enter the number of the WhatsApp account and request a **pairing code**.
4. On the phone: **WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead**, and enter the
   code.

What the site does to be careful: it ignores groups, broadcasts and status updates, sends slowly, and by default answers only
people who are already customers. When you answer a customer on the phone yourself, automatic replies stop in that chat.

If the linked account is your own (the number in `OWNER_WHATSAPP`), write commands into the chat with yourself ("Message
yourself").

The login is stored in `data/whatsapp-session`. Whoever has this folder can read and write messages of the account.

## CallMeBot

CallMeBot can only write to **you**. Customers get nothing, and commands do not work.

1. Open <https://www.callmebot.com/blog/free-api-whatsapp-messages/> and follow the instructions there: save the number shown
   on that page as a contact and send it the activation message.
2. You receive an API key. Set `WHATSAPP_DRIVER=callmebot`, `CALLMEBOT_API_KEY` and `OWNER_WHATSAPP`.

In December 2026 the page said that the bot is full, and showed no number. Then you have to try again another day. The free
service is for personal use, and your alerts, including names and phone numbers of customers, pass through a third party.

## Permission to write to people

WhatsApp demands that people **agreed** to be contacted (*opt-in*) before you write to them first. Many countries demand it
too. The site takes care of it like this:

- The form has a consent box with the text from `legal.consentText` in `site.config.json`. It cannot be sent without it. Name
  WhatsApp in this text, and keep it clear who will write.
- The chat shows the same sentence when it asks for contact details.
- The database stores which number agreed, and when. The consent counts for this number only, not for another one of the same
  person.
- Somebody who sends the tracking code of an order on WhatsApp agrees by writing to you, unless they asked to stop before.
  When the order came without a number, its updates go to this number from then on.
- Whoever sends `stop` or `unsubscribe`, or says it in a sentence such as "stop contacting me", "please remove me from your
  list", "don't message me again" or "no more messages", gets no more updates. When a message mentions stopping but is not
  clear, the answer is "Send STOP to end all updates". That goes for questions such as "No more updates?", for "Stop calling
  me", and for messages that also ask for something else. "Opt me out of the extended warranty" or "stop writing here, my new
  number is …" ends nothing either: such a message goes to you. The site remembers a stop: a tracking code sent later is still
  answered, but it does not switch the updates back on. Only two things do: `start` sent from this very number (`subscribe`,
  `resume` and `opt in` work too), or you on their customer page after they told you so.

`stop` and `start` always work, also while you are in charge of the chat or the assistant has stopped. The site confirms them
at most 6 times in 24 hours per chat, so that a program cannot play with them. After that the wish is still carried out, but
without an answer.

Anybody can type any number into the form or the website chat. So the consent given there counts for that one request, and it never
ends a `stop`: a number that asked to stop gets nothing by WhatsApp, also no confirmation. Whoever leaves a number reads: "If you
once asked us to stop writing on WhatsApp, send START to our WhatsApp number." The price: somebody who forgot about an old `stop`
hears nothing on WhatsApp until they send `start`; with an e-mail address the confirmation goes there.

`stop` and `start` count for the number they were sent from, and only for it. A customer with two numbers, for example after you merged two records, can stop one and go on getting updates on the other; to stop both, they send `stop` from each. Of some people WhatsApp shows only an account and no number. Then nobody can tell which number is meant, so `stop` and `start` from such an account count for all numbers of that customer. The two buttons on the customer's page are your own decision and count for all numbers of that customer.

The site never sends updates to customers who did not agree. If you enter a customer by hand, tick the consent only when the
person really gave it.

WhatsApp also demands that people can reach a human when a program answers. In this site, "talk to a person" always does that,
so please look into the inbox regularly.

## What is sent where

Anybody can type somebody else's number into the form. So a message about an enquiry or an order goes to the addresses that
came with this very enquiry or order, and to no others, even when the customer's record holds more:

| The request came | WhatsApp messages go to | E-mails go to |
|---|---|---|
| from the form | the number typed in it | the address typed in it |
| from the chat on the website | the number the visitor gave in this chat, else the one typed in the same browser before | the same for the address |
| from WhatsApp | the number that wrote | nobody |
| from you (**New order**) | the number you entered, or that the dialog showed | the address you entered, or that the dialog showed |

- WhatsApp also needs consent: given with the request, or on the record that holds this number. No confirmation and no
  update goes to a number whose owner has said `stop`.
- An order that came without a phone number gets one when somebody sends its tracking code on WhatsApp. From then on the
  updates of this order, and of no other, go to the sender.
- A lead that you convert to an order keeps its addresses.
- When you correct the number of a customer, the messages about the orders that came with the old number follow.
- The page of an order shows where its updates go and why not. There you can also release the order, so that it uses the
  addresses on the customer's record (see [ADMIN.md](ADMIN.md#move-an-order-and-tell-the-customer)).

The price of this rule: a regular customer who types only an e-mail address into the form gets no WhatsApp messages about
this order, although you have their number.

A site sends only a limited number of confirmations to one number and for one visitor; see
[ADMIN.md](ADMIN.md#alerts).

## Who gets automatic answers

`WA_AUTOREPLY` decides whom the assistant answers on WhatsApp:

| Value | Who |
|---|---|
| `customers_only` (default) | Known customers, and people whose message contains a tracking code or came from a button of your site |
| `all` | Everybody. Right for a number that is used for nothing else |
| `off` | Nobody. Messages still appear in the inbox |

Whoever gets no automatic answer waits for you: you get an alert for the first message, and a reminder when more follow (at most
one every 10 minutes per chat). They are on the overview page and under **Waiting for you** in the inbox. With `customers_only` that
means everybody who writes for the first time, also private contacts when you use a private number. When you answer them on the phone
(connection *baileys*), the reminders end. Only opening such a chat in the inbox does not take it off the list: answer or close it.

In every case the assistant knows when to stop, because each reply counts as a service message and the other side may be a
program too. One person gets at most 15 automatic replies in an hour and 40 in 24 hours. It stops earlier when the same
message arrives three times within half an hour, or after three answers in a row that were only "I'm not sure". The person is
told once that your team takes over, the chat waits for you, and you get an alert. Your own answers and updates about orders
do not count.

How a stop ends:

| Why it stopped | How it ends |
|---|---|
| The same message three times | When the person writes something else, or after 6 hours |
| 15 replies in an hour | When the person writes something else and there is room again, at the latest after an hour |
| 40 replies in 24 hours, or three times "I'm not sure" | After 24 hours, unless the messages look like a program |

You can end each stop at once: choose **Hand back to assistant** (`ai on 12` from your phone). "Thanks" and "ok" end none, and
the chat stays on your list until you have answered it, or opened it after the assistant is back and has answered.

A chat that you have answered or taken over never goes back to the assistant by itself. While the assistant is stopped by a
limit, you get an alert when the person writes, at most one every 10 minutes per chat, and an extra one when they ask for a
person or want to order. The same text again within 6 hours causes no alert. The price: a customer who sends many short messages has to
wait for you, so look at these alerts.

## When something does not work

First look at the page **WhatsApp** in the admin area. It shows the state of the connection and the reason next to every
failed message. After you fixed the cause, send the message again from there. A message that waits for another attempt says
"It will be tried again". Newer messages of the same chat or about the same order wait behind it, so that they arrive in the
right order; all others pass it. Without a connection to WhatsApp everything waits, for up to 24 hours. A failure
that WhatsApp reports later, after it had accepted the message, is final: nothing is sent again by itself.

### The webhook cannot be verified

- Open `https://YOUR-ADDRESS/healthz` with a phone that is not in your Wi-Fi. If that fails, the site is not reachable from the
  internet: see [DEPLOY.md](DEPLOY.md).
- `WHATSAPP_DRIVER` must be `cloud`, otherwise the address answers "not found".
- The verify token must be exactly the same in both places, without spaces around it.

### I can send, but nothing arrives

- Did you subscribe to the field `messages`, and run the `subscribed_apps` command?
- Is the app in **Live mode**?
- Does the log of the site say "wrong signature"? Then the app secret is wrong.
- Did the address of the site change, for example that of a quick tunnel?

### Error numbers

| Number | Meaning | What to do |
|---|---|---|
| 190 | The access token expired or is wrong | Make a new one ([step 7](#7-make-the-token-last)) |
| 10, 200–299 | The token lacks a permission | Give the system user access to the app **and** the WhatsApp account, then make a new token |
| 100, 131009 | A value is wrong, often the Phone number ID | Compare it with the API Setup page |
| 131026 | Cannot be delivered; usually the number is not on WhatsApp | Check the number, or use another way to reach the person |
| 131030 | The test number may not write to this person | Add the number to the list on the API Setup page (at most 5), or use a real number. For mobile numbers in Argentina, add it without the 9 after the country code |
| 131047 | Outside the 24-hour window | Set up the [templates](#the-24-hour-window-and-templates) |
| 131048, 131049 | WhatsApp holds messages back, because people reported spam or got too many messages | Send less. When WhatsApp refuses the message at once, the site tries again by itself; when it reports the failure later, send it again from the page **WhatsApp** |
| 130429, 131056 | Too many messages at once, or to one person | Nothing. The site tries again by itself |
| 131058 | The template `hello_world` works only with test numbers | Use your own templates |
| 132000 | Wrong number of variables in the template | It must contain exactly one, `{{1}}` |
| 132001 | The template does not exist in this language, or is not approved yet | Compare name and language code letter by letter |
| 132015, 132016 | Meta paused or disabled the template because of its quality | Change it in WhatsApp Manager, or make a new one |
| 368, 131031 | Meta blocked the account | See the notice in WhatsApp Manager |

All numbers are explained in Meta's
[list of error codes](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes).
