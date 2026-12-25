# Working with the admin page

Open `/admin/` behind the address of your site, for example <http://localhost:8080/admin/>, and sign in. It works on a
phone too. A sign-in lasts 12 hours.

Forgot the password? Run `npm run set-password` in the folder of the site.

| Page | What it is for |
|---|---|
| Overview | What is new and what waits for you |
| Inbox | All chats, from the website and from WhatsApp |
| Leads | Enquiries, quote requests and order requests |
| Orders | Orders and their stages |
| Customers | Everybody who left contact details, with their whole history |
| WhatsApp | State of the connection, all messages, and the simulator in demo mode |
| Knowledge base | Answers for the chat |
| Settings | Notifications, AI, WhatsApp, e-mail, password |

## Chats

The assistant answers visitors by itself: about offerings, prices, opening hours, order tracking and everything in the
knowledge base. When a visitor writes something like "talk to a person", the chat waits for you and you get an alert.

**Take over a chat.** Open it in the inbox and choose **Take over**, or simply write. From your first message on, automatic replies are off in this chat, so
that you and the assistant never talk at the same time. While you are in charge, you get a reminder when the visitor writes
again (at most one every 10 minutes per chat).

**When the assistant gives up on WhatsApp.** It stops answering a person after 15 automatic replies in an hour or 40 in a day,
when the same message arrives three times in a row (often the away message of another program), and after three questions in
a row that it cannot answer. The chat then waits for you, and you get one alert.

**Somebody else's details.** A chat belongs to the first person who left contact details in it. When this person later
names somebody else, for example a colleague, those details are in the note of the lead.

**Hand it back.** Choose **Hand back to assistant** when you are done.

**Close it.** Closed chats stay readable. When a website visitor writes again, a new chat begins.

Visitors of the website see your answer while they are on the site, or when they come back with the same browser. To
reach somebody who has left you need their phone number or e-mail address. The assistant asks for it when somebody wants to
buy something.

## From an enquiry to an order

1. A visitor sends the form or tells the chat what they want. It appears under **Leads** with the status *new*.
2. Contact the person and set the status: *contacted*, *qualified* or *lost*. Use the note for yourself.
3. When you agree, **convert** the lead to an order. Give it a title (the customer sees it on the tracking page), a price and
   the expected date. The lead becomes *converted*.

When a visitor chooses "order" in the form, the order is made at once and starts in the first stage. Check it before you
start working: anybody can send the form. Orders by phone or in person: create them on the page **Orders**.

## Move an order and tell the customer

Every order has a tracking code such as `ABCD-2345`. The customer can enter it on the page `/track` or send it in the
chat.

1. Open the order and choose the next stage.
2. Add a note if you like, for example "Collect it any day until 6 pm". The customer sees it on the tracking page.
3. Leave the notification switched on to send the message of this stage with your note and the tracking link.

**Who gets the message.** Anybody can type somebody else's address into the form. So the confirmation and all updates go
only to addresses that came with this very order and are on the customer's record: what was typed in the form, what was
given in the chat the request comes from, or the WhatsApp number that wrote to you. WhatsApp also needs the consent of the
customer, and e-mail has to be set up. Somebody who ordered with an e-mail address only gets WhatsApp updates after sending
the tracking code to your WhatsApp number. A lead you convert keeps the addresses it came with.

The page of an order shows under **Updates for this order** where its messages go, and why one of the ways is not
available. When you know that all addresses on the customer's record belong to the person who ordered, choose **Use all
addresses on the customer's record** there. This cannot be taken back. You also need it after you corrected the number or
the e-mail address of a customer, because the new one did not come with the order.

Orders that you enter yourself on the page **Orders** use all addresses of the customer. Compare the record with what
the caller tells you before you choose an existing customer, or enter an address that is known already.

The texts of the stages are in `site.config.json` under `orderStages`.

Cancelling works the same way: choose *Cancelled*.

## Knowledge base

The questions and answers in `site.config.json` are here automatically. You can switch them on or off here, and change
their text in the file. Everything you add on this page is used by the chat only and does not appear on the website.

Good articles have one topic, a question in the words of your customers, and a short complete answer. Look at chats that the
assistant could not answer: each of them is an idea for a new article.

## Better answers with AI (optional)

Without AI, the chat uses fixed rules and the knowledge base. With AI it understands free questions better, and still only
gets your offerings, your business details, the matching articles and the latest messages of the chat as its source. When the
AI does not answer in time, the rules answer instead.

Under **Settings** enter the address of any service with an "OpenAI-compatible" interface, a key and the name of a model.
Examples:

| Service | Address |
|---|---|
| FreeLLMAPI on the same computer | `http://localhost:3001/v1` |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` |

For Gemini you also have to enter the name of a model; `auto` works only with services that choose one themselves.

The messages of your visitors are sent to this service. Check the provider's current terms: what is free, whether it may be
used for a business, and whether messages are used for training, which some providers do in their free plans. The page
`/privacy` of your site tells visitors about the AI service by itself. The assistant can be wrong, so read its chats now and then.

## The WhatsApp simulator

In demo mode nothing is sent. The page **WhatsApp** shows every message that would have been sent, marked as *simulated*, and
lets you write as if you were a customer:

1. Enter a phone number with country code, for example `+1 202 555 0143`, and a message such as "What do you offer?".
2. The answer appears in the list and the chat in the inbox.
3. Nothing answers? By default only known customers get automatic replies on WhatsApp. Send the tracking code of an order,
   or set automatic replies to *all*.
4. Enter **your own** number (the one saved as owner in the settings) and the message `help` to try the owner commands.

## Commands from your phone

With a real connection that can receive messages (Meta Cloud API or Baileys, not CallMeBot), write these to the WhatsApp
number of your business from the number saved as owner:

| Send | What happens |
|---|---|
| `help` | Lists the commands |
| `orders` | Lists open orders with their codes |
| `leads` | Lists new enquiries |
| `status ABCD-2345 ready` | Moves the order to "Ready" and tells the customer, at the addresses that came with the order |
| `status ABCD-2345 on its way Arrives on Friday` | Same, with the note "Arrives on Friday" |
| `status ABCD-2345 4` | Moves it to the 4th stage |
| `reply 12 We are open until six.` | Answers chat number 12 and takes it over. When WhatsApp does not allow or deliver the answer, you are told |
| `ai on 12` | Turns automatic replies in chat 12 on again |
| `ai off 12` | Turns them off |

The stage can be its name, the beginning of its name or its number. When something is unclear, nothing is changed and the
answer says what is missing. The number of a chat is in every alert.

Everything the owner's number sends counts as a command, so to try the site as a customer use another phone. After 10
messages in an hour that are no commands the site stops explaining them: your phone may have an away message of its own, and
the two would answer each other for ever.

## Alerts

Set your WhatsApp number (and an e-mail address, if you like) in the settings. Then choose what you want to hear about:

- **New visitors:** *digest* (default) sends one summary per hour, only when something happened. *instant* sends an alert per
  visitor, at most one a minute and 30 a day. *off* sends none.
- **First message of a chat**, **somebody wants a person**, **new enquiry**, **new order**: each can be switched off.

Your phone is protected from floods, but nobody who opens chat after chat can hide the important news from you:

- **New chats, and wishes mentioned in a chat:** after 12 alerts in 10 minutes, or 200 in 24 hours, one message says that
  these alerts pause, usually for 30 minutes. After the pause one message lists the chats that still wait for a person.
- **Somebody wants a person, or writes again while you are in charge:** never left out. When more than 12 chats need you
  within 10 minutes, the others come together in one message with links, at most one every 10 minutes.
- **Orders, and enquiries from the form:** never left out. After 200 in 24 hours the others come together in one message with
  codes and links, at most one per hour.

With the official WhatsApp connection this also protects your free messages of the month.

**Confirmations to customers** have a limit too, because anybody can type somebody else's number or e-mail address into the
form or the chat: at most 20 in an hour and 100 in 24 hours for the whole site. The enquiry or order is stored all the same,
and the next summary says how many confirmations were held back. Updates about orders and orders you enter yourself are not
limited. After 5 forms or contact details in 10 minutes from one visitor or internet connection, the form asks to wait; the
chat still takes the request, but records no consent and sends nothing to that address.

## Customers and privacy

- The page of a customer shows everything stored about them.
- **Export** when somebody asks what you know about them.
- **Delete** when somebody asks to be forgotten. Name, phone, e-mail and notes are removed for good; orders stay
  without personal details, because most countries require you to keep business records.
- A customer who sends `stop` on WhatsApp, or a plain sentence such as "please remove me from your list", gets no more updates
  there, until they send `start` or agree again in the form.
  Their customer page shows the date.
- Old backups still contain deleted data. Remove them when their time has come.
