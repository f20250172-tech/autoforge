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
for 180 days after its last sign-in. Whatever strangers send, these browsers still let you in as usual: they have a limit of
their own (10 wrong passwords a minute) and are not refused because somebody guesses from the same internet connection. All
other browsers in the world together get at most 40 guesses a minute, which is 57,600 a day. A password that nobody can guess
from a list, such as the one the site makes at its first start, withstands that for ever; a word from a dictionary does not.

The page says which limit you have met:

- *"Too many attempts from browsers this site does not know":* you are at a new browser, or yours has deleted its cookies, and
  you share the few attempts with whoever is guessing. Waiting may not help. Use a browser in which you signed in before, or
  the link described below.
- *"Too many attempts from your internet connection":* wait a minute.
- *"Too many wrong passwords in this browser":* wait a minute.
- *"Several sign-ins are being checked at the moment":* try again after a few seconds. This attempt was not counted.

**The way in that always works, also when you forgot the password.** Run the password command where the site runs:

| Where the site runs | Command |
|---|---|
| Your computer or server | `npm run set-password` in the folder of the site |
| Docker | `docker compose exec site node scripts/set-admin-password.js` |
| Fly.io | `fly ssh console --pty -C "env DATA_DIR=/data PUBLIC_URL=https://my-shop-name.fly.dev node /app/scripts/set-admin-password.js"` |
| Railway: first `railway link`, then `railway ssh`, and there | `DATA_DIR=/data node /app/scripts/set-admin-password.js` |
| Render: open **Shell** on the page of the service, and there | `DATA_DIR=/data node /app/scripts/set-admin-password.js` |

It asks for the new password, works while the site is running, names the folder it changed and prints a link. When it says
"There is no site in …", nothing was changed: `DATA_DIR` must be the data folder of the site
([more](DEPLOY.md#a-new-admin-password)). Open
the link in the browser you want to use: it signs you in, whatever strangers are doing, and the site knows this browser from
then on. The link works once and for 15 minutes; when it was used or has expired, run the command again. Do not send it to
anybody. The command signs out every browser and makes all others unknown.

**Sign out everywhere.** Lost a phone, or used a computer that is not yours? Choose **Sign out everywhere** under
**Settings**, next to the password. It ends every session, this one too. Only the browser in which you press the button stays
known; all others count as new. Signing out in the normal way keeps the browser known. Changing the password signs out all
other browsers and makes them unknown; the one you use stays signed in.

## Chats

The assistant answers visitors by itself: about offerings, prices, opening hours, order tracking and everything in the
knowledge base. When a visitor writes something like "talk to a person", the chat waits for you and you get an alert.

**Who waits for you.** Everybody whose last message got no answer, and everybody who was told that your team takes over. That
includes people who write to you on WhatsApp for the first time, because by default the assistant answers only known
customers there. You get an alert, and a reminder when they write again (at most one every 10 minutes per chat). The overview page and the
filter **Waiting for you** in the inbox list them. A chat leaves the list when you answer, hand it back or close it. Where the assistant
has answered the last message and goes on, opening the chat is enough; somebody whom nobody has answered stays on the list. "Thank you" from the customer does not remove it.

**Take over a chat.** Open it in the inbox and choose **Take over**, or simply write. From your first message on, automatic replies are off in this chat, so
that you and the assistant never talk at the same time. While you are in charge, you get a reminder when the visitor writes
again (at most one every 10 minutes per chat).

**When the assistant pauses on WhatsApp.** It stops answering a person after 15 automatic replies in an hour or 40 in a day,
when the same message arrives three times within half an hour (often the away message of another program), and after three
questions in a row that it cannot answer. The person reads once that your team takes over, the chat waits for you, and you get
an alert. If you do nothing, the assistant goes on by itself: after repeated text when the person writes something else (not just
"thanks" or "ok"), or after 6 hours; after the limit of an hour within an hour; after the other two after 24 hours. The chat
stays on your list all the same. Until then you get an alert when they write (at most one every 10 minutes per chat, and in any case when
they ask for a person or want to order), but not when the same text comes again within 6 hours. When you answer or take over, the chat stays
yours.

**Phone numbers in a chat.** Sizes, times and prices look like phone numbers, so digits count only with `+` or `00` in front, directly
after words such as "my number is", or in the answer to the question for a number. When the country code is missing, the assistant
adds yours and asks "Is +44 20 7946 0958 your number?"; it uses the number only after a clear "yes". A message that
corrects the number, or says "wait" or "cancel", is none. When the visitor writes on and does not
confirm it after two questions, the chat waits for you, and the alert shows the number as it was typed, "not confirmed". The same
happens with a number that the site cannot use, for example because the country code is missing and you have set none: it asks once
for a complete number, and then the request comes to you. Look at the number before you use it. Somebody who leaves without answering leaves no lead, but the text is in the chat.

**A visitor who sent the form before** gets the answers to a wish in the chat at the same addresses, as long as they use the same
browser and type no others. When they type other details within an hour after the wish, the open enquiry gets these instead, because it
may be another person at the same computer: then you see the new name as "Requested by", and the note of the lead names the former name and
addresses. The assistant asks whether it may write to the new number. An enquiry older than an hour keeps its addresses, and the new
details are only in its note. Read the note before you answer: it shows when two people are involved.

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
set up. The consent box of the form counts for that one request; see [Stopping messages](#stopping-messages). Somebody who ordered with an e-mail address only gets WhatsApp updates after sending
the tracking code to your WhatsApp number. A lead you convert keeps the addresses it came with.

When you correct the number or the e-mail address on the customer's page, the messages about the orders that came with the old
one follow. When you remove it, they no longer go there. Orders and leads on the records of other customers may carry the old
address, too, mostly because the same person ordered on another device. The site then asks, before it saves anything: "1 order
of customer #2 also uses the old number. Change it, too?" **Change them, too** is right when it is the same person;
**Leave them as they are** when it is somebody else. Closing the question saves nothing. Only leads and orders that still go
on are asked about. Merging two customers asks the same about an address that the remaining customer gave up earlier.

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

- **Existing customer:** the dialog shows "Confirmation goes to:" with a box for each address on the record, and where it came
  from: "Wrote to you from this number on 3 May", "Typed in the website form on 2 May, never confirmed" or "Entered by you".
  Tick those the person confirms to you. Only addresses that you entered yourself, or used for an earlier order of this
  customer, are ticked already. When nobody shall get a message, tick **Send no messages about this order**. For WhatsApp the
  dialog also asks whether the person has agreed, unless you noted that on their page; the tick counts for this order.

  **"These may be two people."** Somebody who writes from a number has shown that the number is theirs, not that they are the
  person behind the e-mail address on the same record. A stranger can order with the e-mail address of your customer and then
  write from an own number. Ask the person you are talking to, and tick only what they confirm.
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

**You hear of every order, every enquiry and everybody who waits for you.** Normally each has an alert of its own. When a lot
happens at once, the others come together in one message with a list, at most one every 10 minutes. Nobody can hide the others
from you by sending very much, because everything is counted per internet connection (or WhatsApp number) first:

- **Up to 12 alerts of their own in 24 hours for one connection.** Its first 12 orders, enquiries and waiting chats are named to you
  within about 10 minutes, whatever other people do. What goes beyond comes in a list once an hour; what does not fit there is only
  counted: "And 388 more from the same connection". Reminders about chats that you have answered count separately: 12 in 24 hours on
  time, the others once an hour.
- **In a list everybody has a turn** before somebody has a second one. Customers who ordered before and people on WhatsApp come first.
- **Chats that the assistant answers** are news, not work: up to 6 alerts in 10 minutes, then only a number.

The most that can arrive in 24 hours is 344 messages: 200 single alerts (12 in 10 minutes) and 144 lists. One connection alone
can cause 60. Alerts about new visitors, summaries and answers to your commands come on top.

A list that does not fit into one message goes on in the next one. Without a message from you in the last 24 hours, WhatsApp
only allows short ones: then a long list has codes and numbers only, with one link for all. A short list has room for about
60 connections, a long one for about 300. Only when more than that send something in the same 10 minutes, it takes longer. Everything is
in the admin area at once.

With the official WhatsApp connection this also protects your free messages of the month.

**Confirmations to customers** have limits too, because anybody can type somebody else's number or e-mail address into the
form or the chat. For one internet connection: 5 in an hour and 10 in 24 hours, but its first 3 orders of a day are always confirmed at once. For one phone number or e-mail address: 5 in
24 hours, at most 3 of them because of the same connection. For the whole site: 20 in an hour and 100 in 24 hours for enquiries. For orders:
the first 3 of up to 100 connections, and another 100, so at most 400 in 24 hours.
Updates about orders, orders you enter yourself and leads you convert are not limited.

**What "held back" means.** The enquiry or order itself is always stored. What is held back is a message about it:

| | What happens | Where you find it |
|---|---|---|
| Confirmation of an enquiry | It is left out and not sent later | The next summary says how many; the enquiries are under **Leads** |
| Confirmation of an order | It waits and is sent when there is room, for up to 3 days, one per connection in turn. The page tells the customer to keep the code | The next summary names the orders that wait, and later those that got none. Write to these customers yourself |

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
- Next to a phone number and an e-mail address you see where it came from. **"Typed in the website form on …, never
  confirmed"** means that nothing has shown yet that it belongs to this person. Most honest customers have this mark. A number
  says "wrote to you from this number" once somebody has done so on WhatsApp, and both say "entered by you" when you enter them.
- **Export** (**Export data**) when somebody asks what you know about them. The file names records that are possibly the same
  person by their number only, because they may belong to somebody else.
- The CSV lists of leads and orders have the columns *Requested by*, *Request phone* and *Request e-mail*: what was typed with
  this very request. *Customer*, *Phone* and *E-mail* are from the customer's record.

### Possibly the same person

When somebody types a known address together with a new one, the site cannot tell whether this is your customer with a second
phone or a stranger who knows the address. It makes a separate customer, writes a note on both records, and shows the card
**Possibly the same person** on both pages, with the reason and the date ("One form named addresses of both, 3 May"). The
messages about each order go to the addresses that came with it, so they arrive also while you have not decided.

The card shows 10 records: those with the same name first, then those with orders or a proved address. "And 12 more records"
means that there are others; search for the number or the e-mail address to see them all. Strangers can make this list long, but
not endless: the form and the chat accept 5 new contact details in 10 minutes per internet connection. When forms name
addresses of two customers you already have, the site keeps at most 20 such pairs per customer, counts each pair at most once
a day, and only tells you the number of the others.

- **They are one person** (you know it, or you asked): choose **Merge into this customer** on the page of the record you want
  to keep. Chats, leads, orders and addresses move there, and the other record disappears. A second number or address is kept
  and still finds the customer. This cannot be undone. Each number keeps its own word about WhatsApp messages: a number that
  asked to stop gets nothing afterwards either, and the other one is written to as before.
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

When there are more than 10 such records, one further choice counts for all the others together. If new ones appear while you
decide, nothing is deleted and the site asks you to look again. E-mails that still wait for the deleted person are not sent, except
those of records you keep. A "stop" of the deleted number is forgotten as well: when somebody types the number into the form
later, that request counts like one of a new customer.

Old backups still contain deleted data. Remove them when their time has come.

### Stopping messages

- A customer who sends `stop` on WhatsApp, or a plain sentence such as "please remove me from your list", gets no more updates
  there, also no confirmation, until the number itself sends `start` or you decide otherwise. A question ("No more updates?"), a request about phone
  calls, or "stop" together with another wish ends nothing: the customer is told to send STOP.
  Their customer page shows the date.
- **What somebody types into the form or the website chat never ends a "stop"**, because anybody can type the number. The request
  arrives as always, and the confirmation goes by e-mail when an address was given. The form tells everybody who leaves a
  number: "If you once asked us to stop writing on WhatsApp, send START to our WhatsApp number."
- The person tells you on the telephone that they want messages again? Choose **Switch on again** on the customer's page. The
  site keeps a record of this in its log. Entering an order with "Has agreed to receive WhatsApp messages" does not do it.
- The person tells you to stop? Choose **The person asked to stop WhatsApp messages** on the customer's page.
- The consent box of the form counts for that one request: its confirmation and its updates. For orders that you enter later,
  tick the consent in the order dialog, or on the customer's page for all of them. The list of customers says "For a request",
  "Agreed", "Stopped" or "Not agreed".
- `stop` and `start` count for the number they were sent from and for no other, also after you merged two customers. When
  WhatsApp shows only an account and no number, they count for all numbers of the customer. The page
  shows each number that stopped. Your own two buttons, **The person asked to stop WhatsApp messages** and **Switch on again**,
  count for all numbers of the customer.
