# Working with the admin page

Open `/admin/` behind the address of your site, for example <http://localhost:8080/admin/>, and sign in. It works on a
phone too. A sign-in lasts 12 hours. If you cannot get in, see [Signing in](#signing-in).

| Page | What it is for |
|---|---|
| Overview | What is new and what waits for you |
| Inbox | All chats, from the website and from WhatsApp |
| Leads | Enquiries, quote requests and order requests |
| Orders | Orders and their stages |
| Customers | Everybody who left contact details, with their whole history |
| WhatsApp | State of the connection, all messages, and the simulator in demo mode |
| Knowledge base | Answers for the chat |
| Settings | Notifications, AI, WhatsApp, e-mail, password, sign out everywhere, backups |

## Signing in

**While somebody is guessing your password.** The site remembers the browsers in which you signed in, up to 10 of them, each
for 180 days after its last sign-in. When many wrong passwords arrive for your user name, these browsers still let you in as
usual. All other browsers in the world together then get only 10 more attempts a minute.

- *You are at a browser you know:* sign in as always. After 5 attempts in a minute from your internet connection, or 10
  wrong passwords in a minute in this browser, wait a minute.
- *You are at a new browser, or your browser has deleted its cookies:* you share the few attempts with whoever is guessing,
  so you may read "Too many sign-in attempts". Use a browser in which you signed in before, or try again after a minute.
- *"Several sign-ins are being checked at the moment":* try again after a few seconds. This attempt was not counted.

**Forgot the password?** On the computer that runs the site, open its folder in a terminal and run
`npm run set-password`. It asks for the new password and works while the site is running. It signs out every browser and
makes all of them unknown, so do not use it only because of "Too many sign-in attempts": it does not end an attack, and
afterwards none of your browsers has the advantage described above until you have signed in there again.

**Sign out everywhere.** Lost a phone, or used a computer that is not yours? Choose **Sign out everywhere** under
**Settings**, next to the password. It ends every session, this one too, and all browsers count as new. Signing out in the
normal way keeps the browser known. Changing the password signs out all other browsers and makes them unknown; the one you
use stays signed in.

## Chats

The assistant answers visitors by itself: about offerings, prices, opening hours, order tracking and everything in the
knowledge base. When a visitor writes something like "talk to a person", the chat waits for you and you get an alert.

**Take over a chat.** Open it in the inbox and choose **Take over**, or simply write. From your first message on, automatic replies are off in this chat, so
that you and the assistant never talk at the same time. While you are in charge, you get a reminder when the visitor writes
again (at most one every 10 minutes per chat).

**When the assistant pauses on WhatsApp.** It stops answering a person after 15 automatic replies in an hour or 40 in a day,
when the same message arrives three times within half an hour (often the away message of another program), and after three
questions in a row that it cannot answer. The person reads once that your team takes over, the chat waits for you, and you get
an alert. After repeated text or the limit of an hour the assistant goes on by itself: when the person writes something else
and the limit allows it, or after 3 hours. Until then you get an alert when they write (at most one every 10 minutes per chat, and in any case when
they ask for a person or want to order), but not when the same text comes again. When you answer or take over, the chat stays
yours.

**Somebody else's details.** A chat belongs to the first person who left contact details in it. When this person later
names somebody else, for example a colleague, those details are in the note of the lead. When very many details come from one
place, or one chat has already created three customers, no further customers are created. The details are in the note of the
lead or in the chat itself, which then waits for you; the alert says "Contact details in chat #12 need your attention".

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
start working: anybody can send the form. Orders by phone or in person: see
[Enter an order yourself](#enter-an-order-yourself).

## Move an order and tell the customer

Every order has a tracking code such as `ABCD-2345`. The customer can enter it on the page `/track` or send it in the
chat.

1. Open the order and choose the next stage.
2. Add a note if you like, for example "Collect it any day until 6 pm". The customer sees it on the tracking page. When a
   newer update overtakes one that was not sent yet, your note goes along.
3. Leave the notification switched on to send the message of this stage with your note and the tracking link.

Cancelling works the same way: choose *Cancelled*. The texts of the stages are in `site.config.json` under `orderStages`.

**Who gets the message.** Anybody can type somebody else's address into the form. So the confirmation and all updates go
only to the addresses that came with this very order: what was typed in the form, what was given in the chat the request
comes from, or the WhatsApp number that wrote to you. WhatsApp also needs the consent of the customer, and e-mail has to be
set up. Somebody who ordered with an e-mail address only gets WhatsApp updates after sending
the tracking code to your WhatsApp number. A lead you convert keeps the addresses it came with.

When you correct the number or the e-mail address on the customer's page, the messages about the orders that came with the old
one follow. When you remove it, they no longer go there.

**Release an order.** The page of an order shows under **Updates for this order** where its messages go, and why one of the
ways is not available. When the customer's record would lead somewhere else, there is a button **Use all addresses on the
customer's record**, and the question that follows names these addresses. Choose it only when you know that all of them
belong to the person who ordered. From then on the record counts, and the addresses that came with the order are used only
where the record has none. This cannot be taken back.

**Two names.** When the name typed with an enquiry or order is not the one on the customer's record, the lists, the pages and
your alerts say "Requested by" with the typed name. It may be another member of the family, or somebody who typed an address
that is not theirs. "Phone given" and "E-mail given" on the page show typed addresses that the record does not have. Messages
greet with the typed name, not with the one on the record, unless you have released the order.

### Enter an order yourself

Choose **New order** on the page **Orders** or on the page of a customer.

- **Existing customer:** the dialog shows "Confirmation goes to:" with the addresses on the record. An address that was typed
  by a visitor and never confirmed has a box with a tick. Take the tick away when you do not know the address; the order then
  sends nothing there.
- **New customer:** messages about the order go to the addresses you enter, and to no others. Tick "Has agreed to receive
  WhatsApp messages" only when the person has said so.

The dialog can ask two questions. In both cases nothing has been stored yet:

1. **"These details belong to customer #12 … who also has …"** The number or the e-mail address you typed is on a record that
   names further addresses, or on several records. A stranger may have made such a record. **Use customer #12** adds the order
   to this customer, and its messages still go only to the addresses you typed. If that is not the person you are talking to,
   compare the record first, or change what you typed.
2. **"The contact details of this customer have changed. Please check them again."** Somebody changed the record while the
   dialog was open. It shows the addresses as they are now; check them and choose **Create order** again.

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
messages in an hour, or 40 in 24 hours, that are no commands (pictures count as well) the site stops explaining them: your
phone may have an away message of its own, and the two would answer each other for ever.

## Alerts

Set your WhatsApp number (and an e-mail address, if you like) in the settings. Then choose what you want to hear about:

- **New visitors:** *digest* (default) sends one summary per hour, only when something happened. *instant* sends an alert per
  visitor, at most one a minute and 30 a day. *off* sends none.
- **First message of a chat**, **somebody wants a person**, **new enquiry**, **new order**: each can be switched off.

Alerts can arrive bundled: one message with a list of links instead of one message each. Your phone is protected from floods,
but nobody who opens chat after chat can hide the important news from you:

- **New chats, and wishes mentioned in a chat:** after 12 alerts in 10 minutes, or 200 in 24 hours, one message says that
  these alerts pause: for 30 minutes, or, after 200, until enough of them are a day old. After the pause one message lists
  the enquiries that were noted in chats meanwhile and the chats that still wait for a person.
- **Somebody wants a person, or writes again while you are in charge:** never left out. When more than 12 chats need you
  within 10 minutes, or after 60 such alerts in 24 hours, the others come together in one message with links: at first at
  most every 10 minutes, later every 30 and then every 60 minutes while it goes on. Customers and people on WhatsApp are at
  the top of the list. That makes at most 100 messages in 24 hours.
- **Orders, and enquiries from the form:** never left out. After 200 in 24 hours the others come together in one message with
  codes and links, at most one per hour.

A list that does not fit into one message goes on in the next one. Without a message from you in the last 24 hours, WhatsApp
only allows short ones, so write to your business number now and then when a lot is going on.

With the official WhatsApp connection this also protects your free messages of the month.

**Confirmations to customers** have limits too, because anybody can type somebody else's number or e-mail address into the
form or the chat. For one internet connection: 5 in an hour and 10 in 24 hours. For one phone number or e-mail address: 3 in
24 hours. For the whole site: 20 in an hour and 100 in 24 hours for enquiries, and another 100 in 24 hours for orders.
Updates about orders, orders you enter yourself and leads you convert are not limited.

**What "held back" means.** The enquiry or order itself is always stored. What is held back is a message about it:

| | What happens | Where you find it |
|---|---|---|
| Confirmation of an enquiry | It is left out and not sent later | The next summary says how many; the enquiries are under **Leads** |
| Confirmation of an order | It waits and is sent when there is room, for up to 3 days | The next summary names the orders that wait, and later those that got none. Write to these customers yourself |
| Your alert about a wish in a chat, during a pause | It comes in a list | The message at the end of the pause, or the hourly list; the wish is under **Leads** |

The summary also comes when you have switched off the summary about visitors, by WhatsApp or e-mail, whichever you have set
up. The pages of a lead and of an order do not show that a confirmation was held back. A confirmation that was tried and
failed is something else: it is on the page **WhatsApp**, with the reason.

If confirmations are held back although little is going on, look at "Visitor address" in the settings: behind a tunnel or
proxy that is not set up there, all visitors seem to come from one connection. The same happens to the visitors of a large
office or a mobile network that shares one address.

After 5 forms or contact details in 10 minutes from one visitor or internet connection, the form asks to wait. The chat goes
on answering, but creates no new customer from further details: they are a note on the lead, or the chat waits for you.

## Customers and privacy

- The page of a customer shows everything stored about them.
- **"Typed by a visitor, never confirmed"** next to a phone number or an e-mail address means that somebody typed it into the
  form or the chat, and nothing has shown yet that it is theirs. Most honest customers have this mark. It goes away for a
  number when the person writes to you from it on WhatsApp, and for both when you type the address into a new order for them.
- **Export** (**Export data**) when somebody asks what you know about them. The file names records that are possibly the same
  person by their number only, because they may belong to somebody else.
- The CSV lists of leads and orders have the columns *Requested by*, *Request phone* and *Request e-mail*: what was typed with
  this very request. *Customer*, *Phone* and *E-mail* are from the customer's record.

### Possibly the same person

When somebody types a known address together with a new one, the site cannot tell whether this is your customer with a second
phone or a stranger who knows the address. It makes a separate customer, writes a note on both records, and shows the card
**Possibly the same person** on both pages. The messages about each order go to the addresses that came with it, so they
arrive also while you have not decided.

- **They are one person** (you know it, or you asked): choose **Merge into this customer** on the page of the record you want
  to keep. Chats, leads, orders and addresses move there, and the other record disappears. A second number or address is kept
  and still finds the customer. Somebody who asked to stop messages is not switched on again by a merge. This cannot be
  undone.
- **You are not sure:** leave both as they are.
- For two records without this card there is **Merge with another customer** under *Privacy*.

When you want to give a customer an address that another record has, the site refuses and names that record. If both are the
same person, merge them.

### Delete a customer

**Delete personal data** when somebody asks to be forgotten. Name, phone, e-mail and notes, earlier ones too, are removed for
good, also from old messages; orders stay without personal details, because most countries require you to keep business
records. A name that somebody else wrote in their own chat or form stays there unless an address of the person stands next to
it.

If there are records that are possibly the same person, you choose for each of them:

| Choice | When | What happens |
|---|---|---|
| The same person: delete this record as well | It is a duplicate of this customer | Both are deleted |
| Somebody else: remove the addresses of this customer from it | A different person whose record or orders hold an address of this customer | The other record stays. Its orders send no more updates to the removed addresses |
| Somebody else: keep it exactly as it is | You delete the record of a stranger, and the other one is the real customer who uses the address | Nothing changes there, and their order updates go on |

The third choice matters most when you delete spam: a stranger may have typed the address of a real customer.

Old backups still contain deleted data. Remove them when their time has come.

### Stopping messages

- A customer who sends `stop` on WhatsApp, or a plain sentence such as "please remove me from your list", gets no more updates
  there, until they send `start` or agree again in the form. A question ("No more updates?"), a request about phone
  calls, or "stop" together with another wish ends nothing: the customer is told to send STOP.
  Their customer page shows the date.
