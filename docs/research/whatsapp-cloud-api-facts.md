# WhatsApp Cloud API — verified facts (collected 2026-12-22…24 from Meta documentation)

## Graph API version (changelog page, updated Oct 29 2026, fetched 2026-12-24)
- Latest: v27.0 introduced November 4, 2026 (available until TBD)
- v26.0 July 29, 2026 (TBD); v25.0 Feb 18, 2026 (until July 29, 2028); v24.0 Oct 8, 2025 (until Feb 18, 2028)
- v23.0 May 29 2025 (until Oct 8 2027); v22.0 Jan 21 2025 (until May 20 2027); v21.0 Oct 2 2024 (until Jan 21 2027)
- v20.0 expired Sep 24 2026; v19 May 21 2026
- URL: https://developers.facebook.com/docs/graph-api/changelog -> https://developers.facebook.com/documentation/development/graph-api/changelog
- WhatsApp docs examples all use v27.0 (docs updated Nov 4, 2026)

## Docs moved
- developers.facebook.com/docs/whatsapp/... -> developers.facebook.com/documentation/business-messaging/whatsapp/...
- Append .md to get markdown version

## Send (send-messages page, updated Nov 4 2026)
- POST /<PHONE_NUMBER_ID>/messages ; common payload messaging_product, recipient_type, to, type, <type>: {}
- recipient_type individual | group
- NEW: "recipient" property = BSUID (business-scoped user ID) alternative to "to"; if both, "to" used. omit both -> error 100 "The parameter to is required."
- authentication templates cannot be sent to BSUID -> error 131062
- NEW: messaging_account_id property if token has access to more than one Messaging account on phone number
- response: messaging_product, contacts[{input, wa_id}], messages[{id, group_id?, message_status?}] ; message_status only for templates being paced
- With recipient BSUID: contacts[{input, user_id}] no wa_id; parent_user_id optional
- phone formats: + - ( ) spaces supported; if plus omitted, business number's country calling code is PREPENDED -> wrong number. Recommend include + and country code.
- Brazil & Mexico: prefix may be modified by Cloud API
- Media link cached 10 minutes
- Order not guaranteed; wait for delivered status
- TTL: 30 days default; auth templates 10 minutes; dropped messages if TTL exceeded
- text body max 4096 chars; preview_url optional boolean; URL must begin http:// or https://; first URL only
- interactive button: body max 1024, button id max 256, title max 20, footer max 60, max 3 buttons, header optional (text/image/video/document)
- mark as read: {"messaging_product":"whatsapp","status":"read","message_id":"wamid..."} -> {"success": true}; within 30 days; marks earlier messages read; invalid id -> 131009
- typing indicator: same + "typing_indicator":{"type":"text"}; dismissed when you respond or after 25 seconds -> {"success": true}

## CallMeBot (page modified 2025-07-30; fetched cached 2026-12-24)
- GET https://api.callmebot.com/whatsapp.php?phone=[phone_number]&text=[message]&apikey=[your_apikey]
- Setup: add bot phone number to contacts; send "I allow callmebot to send me messages"; receive "API Activated for your phone number. Your APIKEY is 123123"
- NOTE on page: "(The bot is currently full. Please check back in a few days; once slots are available, the phone number will be visible.)" number masked +34*********
- "Note: The Free API is only for personal use." ; "If you don't receive the ApiKey in 2 minutes, please try again after 24hs."
- cannot: send to others, groups, from your number, images, buttons, documents, receive answers -> textmebot.com / twilio

## Pricing (pricing.md cached 2026-12-23) -- file pages/pricing.md
- Per-message pricing since July 1, 2025; charged only when DELIVERED; rate by category x market (recipient country calling code)
- 5 categories: marketing, utility, authentication (templates); service, Meta Business Agent (non-template). MBA introduced July 1 2026: $2.00/1M tokens, ~4-5c/msg
- !!! Effective Oct 1, 2026: Meta RESUMED charging for service messages (free since Nov 1 2024) and utility templates in open CSW (free since July 1 2025)
- Free tier: 1,000 service messages per month PER BUSINESS PHONE NUMBER, no rollover, reset monthly at 12am Messaging-account tz. Charged from 1,001st.
- No payment method: service messages within free tier delivered; after free tier NOT delivered.
- Free entry point (FEP) window: user messages via Click-to-WhatsApp ad (Android/iOS app only), business responds within CSW -> that msg free and opens FEP up to 7 days (72h was old); marketing/utility/auth/service free. (page says "may remain open for up to 7 days")
- pricing object in status webhook: {"billable":false,"pricing_model":"PMP","type":"free_customer_service","category":"service","subtype":"free_tier"} ; charged: {"billable":true,"pricing_model":"PMP","type":"regular","category":"service"}
- utility in CSW: type changed from free_customer_service to regular on Oct 1 2026
- Volume tiers only for utility & authentication
- 47 markets on rate card (39 named + 8 regions); 16 currencies
- Pricing calendar: updates only Jan 1/Apr 1/Jul 1/Oct 1; notice 1 month (rate), 3 months (add-on), 6 months (model change)
- Rates from Jan 1, 2027: USD decrease for India & Indonesia; Colombia higher utility/auth/service
- AI Providers pricing policy effective Feb 16 2026 updated May 12 2026 (separate page)
- Gov/non-profit: service free beyond free tier through Dec 31 2027 (subtype paid_exempt)
- Conversation-based pricing deprecated, replaced July 1 2025

## Error codes (error-codes.md cached 2026-12-23) -- file pages/error-codes.md
- shape: {"error":{"message":"(#130429) Rate limit hit","type":"OAuthException","code":130429,"error_data":{"messaging_product":"whatsapp","details":"Cloud API message throughput has been reached."},"error_subcode":2494055,"fbtrace_id":"Az8or2yhqkZfEZ-_4Qn_Bam"}}
- error_subcode: "Deprecated. Will not be returned in v16.0+ responses." (but example still shows it)
- webhook errors in 3 places: value.errors ; value.messages[].errors ; value.statuses[].errors

## Webhooks (overview.md, create-webhook-endpoint.md, reference/messages.md, status.md) cached 2026-12-22/23
- GET <CALLBACK_URL>?hub.mode=subscribe&hub.challenge=<..>&hub.verify_token=<..> ; respond 200 + hub.challenge ; else non-200
- POST headers: Content-Type: application/json ; X-Hub-Signature-256: sha256=<hex> ; HMAC-SHA256(payload, app secret)
- Respond 200; else retried immediately then decreasing frequency for up to 7 days; dedupe needed; "Unacknowledged responses will be dropped after 7 days"
- Batching: max 1000 updates per POST, not guaranteed
- Payload up to 3 MB
- TLS required, valid cert, self-signed NOT supported
- App must be Live mode for some webhooks ("some webhooks will not be sent if your app is in Dev mode")
- permissions: whatsapp_business_messaging (messages, calls webhooks), whatsapp_business_management (others)
- Dashboard: App Dashboard > WhatsApp > Configuration (or Use cases > Customize > Configuration if created via "Connect with customers through WhatsApp" use case)
- timestamp = unix seconds as STRING; resolution 1 s; webhooks can be delayed/out of order; keep furthest status: sent<delivered<read<played ; failed terminal
- delivered webhook may be skipped if read at same time
- BSUID: contacts[].user_id, messages[].from_user_id always included; contacts[].wa_id + messages[].from "Included if the phone number is available" when user has a username; contacts[].profile.username only if username
- statuses: id, status, timestamp, recipient_id, recipient_user_id, conversation{} (omitted v24+ unless FEP), pricing{billable,pricing_model,type,category,subtype}, errors[{code,title,message,error_data{details},href}]
- failed status webhooks omit contacts array; pricing only in sent + one of delivered/read
- status values: sent, delivered, read, failed, played
- pricing.category values: authentication, authentication-international, group_marketing, group_service, group_utility, marketing, marketing_lite, referral_conversion, service, utility
- pricing.type: regular | free_customer_service | free_entry_point | free_group_customer_service
- interactive button reply webhook: messages[].type="interactive", interactive{type:"button_reply", button_reply{id,title}}, context{from,id}

## Messaging limits (messaging-limits.md cached 2026-12-23)
- limit = max unique WhatsApp users you can message OUTSIDE a customer service window in moving 24h; portfolio-level, shared by all numbers
- new portfolios: 250 ; -> 2,000 via scaling path (business verification | partner verification | 2,000 delivered template msgs to unique users in 30 days w/ high quality) ; then auto 10,000 / 100,000 / unlimited
- GET /<PHONE_NUMBER_ID>?fields=whatsapp_business_manager_messaging_limit -> {"whatsapp_business_manager_messaging_limit":"TIER_250","id":"..."} ; messaging_limit_tier deprecated

## BSUID / usernames (bsuid.md cached 2026-12-23, doc changelog through Nov 5 2026) -- pages/bsuid.md
- BSUIDs in webhooks since early April 2026; sending to BSUID supported since July 2026; usernames rolling out gradually in 2026; business usernames reservable from June 29 2026
- BSUID format: ISO 3166 alpha-2 country code + "." + up to 128 alphanumeric chars e.g. US.13491208655302741918 ; parent: US.ENT.11815799212886844830
- scoped per business portfolio; regenerated if user changes phone number (system message webhook type user_changed_number w/ previous_user_id; or user_changed_user_id)
- Phone number included in webhooks for username adopters only if: messaged/called the user's phone within last 30 days (per business phone number), or received msg/call from user's phone within 30 days, or user in contact book
- incoming: contacts[].wa_id and messages[].from CAN BE OMITTED (not empty string); contacts[].user_id + messages[].from_user_id always; contacts[].profile.username when adopted
- send: "recipient": "<BSUID>" ; "to" takes precedence if both; response contacts[{input,user_id}] no wa_id
- error 131062 "Business-scoped User ID (BSUID) recipients are not supported for this message." (auth templates one-tap/zero-tap/copy-code)
- REQUEST_CONTACT_INFO button (utility/marketing templates or interactive type request_contact_info) to ask for phone number -> contacts webhook
- "Supporting BSUID is required for all partners and directly-integrated businesses"
- Webhook test tool: App Dashboard > Use cases (pencil) > Connect with customers through WhatsApp > Customize > Configuration (App Dashboard > WhatsApp > Configuration for apps created before December 2025); "Test" link next to messages field; scenarios w/ & w/o username

## Get started (get-started.md cached 2026-12-23)
- Prereqs: Facebook account or managed Meta account; developer registration https://developers.facebook.com/async/registration/ ; WhatsApp-enabled device
- Step1: https://developers.facebook.com/apps > Create App > name+email > use case "Connect with customers through WhatsApp" > select/create business portfolio > Create app. Redirect to Customize use case > Connect on WhatsApp > Quickstart
- Step2: "Start using the API" -> API Setup page; connect app to a Messaging account (select or "Create a WhatsApp Business account"); Messaging account ID displayed in API Setup panel
- Step3: "Generate access token" (temporary); select From phone number; add a To phone number; "Send message"; reply back to open CSW
- Step4: test webhook app (set-up-whatsapp-echo-bot)
- Step5: system user: business.facebook.com/latest/settings > System users > Add+ ; Assign Assets: app -> Manage app (Full control); WhatsApp account -> Manage WhatsApp Business accounts (Full control); employee system user: also assign the Messaging account; Generate token; "Under Token expiration, select 60 days"; perms business_management, whatsapp_business_messaging, whatsapp_business_management
- Step6: curl example still uses v23.0 in the get-started page
- NOTE terminology: "Messaging account" (ID = what used to be called WABA ID), "WhatsApp account (WAAC)" new account model

## Access tokens (access-tokens.md cached 2026-12-22)
- direct developer -> System User access token; user access tokens "expire quickly, so you have to keep generating a new one every few hours"; App Dashboard > WhatsApp > API setup panel always generates a new User access token whenever you visit it
- System user: admin or employee; error code 200 if no asset access; "choose a token expiration preference"; "A test phone number does not limit the lifetime of a system token."
- Header: Authorization: Bearer <token> ; tokens opaque, variable length

## Throughput (throughput.md cached 2026-12-22)
- 80 mps default per registered business phone number, up to 1,000 mps auto upgrade; inclusive of inbound+outbound; coexistence (WA Business app) numbers fixed 20 mps
- exceeding -> error 130429 ; pair rate limit separate (131056)
- webhook server latency standard: median <= 250ms, <1% over 1s; retries up to 7 days exponential backoff
- GET /<PHONE_NUMBER_ID>?fields=throughput

## Templates (templates/overview.md cached 2026-12-22; utility-templates.md cached 2026-12-22)
- Template = Messaging account asset; only msg type allowed outside CSW
- create: POST /<WABA_ID>/message_templates {name, category, language, parameter_format, components[]} ; max 100 template creations per hour per Messaging account
- name: max 512 chars, lowercase alphanumeric + underscore; names not unique across languages
- categories: authentication | marketing | utility ; parameter_format named | positional (default positional)
- named: {{first_name}} ; send: {"type":"text","parameter_name":"first_name","text":"Jessica"} ; positional {{1}} {{2}} send: [{"type":"text","text":"Jessica"},...] in order
- body text max 1024 chars; footer max 60 no variables; up to 10 buttons (utility): copy code, phone number, quick-reply, URL
- create response: {"id":"546151681022936","status":"PENDING","category":"UTILITY"} ; review can take up to 24 hours; status must be APPROVED
- utility template w/ marketing content auto re-categorized as marketing
- GET /<TEMPLATE_ID>?fields=status -> {"status":"APPROVED","id":"..."}
- template limits: unverified portfolio 250 templates per Messaging account; verified + approved display name -> 6,000
- templates inactive 12 months archived, deleted after 28 days
- send template response includes messages[0].message_status e.g. "accepted" (pacing) -- example shows "message_status":"accepted"
- send template body:
  {"messaging_product":"whatsapp","recipient_type":"individual","to":"16505551234","type":"template","template":{"name":"reservation_confirmation","language":{"code":"en_US"},"components":[{"type":"body","parameters":[{"type":"text","parameter_name":"day","text":"Saturday"}]}]}}

## About the platform (about-the-platform.md cached 2026-12-23)
- New account model: WhatsApp account (WAAC) = phone numbers, display name, usernames; Messaging account = templates, billing, payment methods. Both under business portfolio.
- Test resources: "a test WhatsApp account, test Messaging account, and test business phone number are automatically created for you... relaxed messaging limits and don't require a payment method on file in order to send template messages"
- Delete test resources: App Dashboard > WhatsApp > Configuration > Test Account > Delete
- Rate limits (management endpoints): 200 requests/hour per app per Messaging account default; 5000/hour for active Messaging accounts w/ >=1 registered phone number
- PAIR RATE LIMIT: 1 message every 6 seconds to same user (0.17 msg/s) ~10/min, 600/hour; exceed -> 131056. Burst up to 45 messages in 6 seconds "borrows" from future quota; burst of 20 requires ~2 min wait. Retry after 4^X seconds (X=0,1,2...) until success.
- "Authentication uses OAuth (not 2.0) access tokens"
- Meta Business Agent: Meta's own AI agent product on WhatsApp (docs /documentation/meta-business-agent/get-started)
- opt-in required before sending templates

## Phone numbers (phone-numbers.md cached 2026-12-23)
- test business phone number generated and registered automatically on Get Started
- Registered number cap: new portfolios capped at 2 registered business phone numbers; -> 20 when verified or messaging limit 2,000
- Real number: must be owned by you, country+area code, receive voice or SMS, NOT already in use with WhatsApp (must delete WhatsApp account first)
- WhatsApp Manager cannot delete a Meta test number
- Phone format: + - ( ) spaces supported. "We highly recommend that you include both the plus sign and country calling code... If the plus sign is omitted, your business phone number's country calling code is prepended to the customer's phone number." Table (business in India 91): "+16315551234"->ok; "+1 (631) 555-1234"->ok; "(631) 555-1234"->+916315551234 wrong; "1 (631) 555-1234"->+9116315551234 wrong.
- Brazil/Mexico: "the extra added prefix of the phone number may be modified by the Cloud API"
- GET /<PHONE_NUMBER_ID>?fields=status -> {"status":"CONNECTED","id":"..."}

## Messages API reference (message-api.md fetched live 2026-12-24)
- POST https://graph.facebook.com/{Version}/{Phone-Number-ID}/messages ; headers Authorization (Bearer), Content-Type one of application/json | application/x-www-form-urlencoded | multipart/form-data
- base props: messaging_product, recipient_type (individual|group), to, type, context{message_id} (reply-to)
- interactive.type one of button, call_permission_request, catalog_message, list, product, product_list, flow (+ cta_url, location_request_message, request_contact_info in guides)
- header.type text|video|image|document ; header.text; body.text required; footer.text
- response: MessageResponsePayload {contacts[{input,wa_id}], messages[{id, message_status}], messaging_product}
- message_status one of "accepted", "held_for_quality_assessment", "paused"
- mark read response {success: boolean}

## AI Providers (pricing/ai-providers.md cached 2026-12-23)
- "AI Providers" defined in WhatsApp Business Solution Terms updated Jan 15 2026: providers/developers of AI/ML tech such as LLMs, generative AI platforms, general-purpose AI assistants... Only permitted to offer general-purpose AI assistants on WABP where Meta legally required (Italy, EU/EEA, Brazil, Türkiye, UK).
- Does NOT change how Meta charges all other businesses. Webhook pricing.category general_purpose_ai for AI providers.
- => a business using an LLM to answer ITS OWN customers' support questions is not a general-purpose AI assistant provider (need to quote terms for exact wording)

## Dashboard (create-an-app/whatsapp-use-case.md fetched live 2026-12-24)
- Permissions default: public_profile, whatsapp_business_management, whatsapp_business_messaging (required, added by default); business_management optional
- API Setup: "Access Token – Generate short-lived access tokens to test your API calls." ; Select From and To phone numbers ; "Add a payment method in the business manager to start sending business-initiated messages to your customers."
- Configuration: Webhooks (callback URL + verify token, "Verify and Save"); Permanent token link; Phone numbers; Test account - Delete
- Publish: app icon, privacy policy URL, data deletion URL required to publish (Live mode)

## Graph API webhooks generic (docs/graph-api/webhooks/getting-started cached 2026-12-23)
- hub.mode always "subscribe"; hub.challenge "An int you must pass back to us"; hub.verify_token
- "We sign all Event Notification payloads with a SHA256 signature and include the signature in the request's X-Hub-Signature-256 header, preceded with sha256=. You don't have to validate the payload, but you should."
- generic: retry "immediately, then a few more times with decreasing frequency over the next 36 hours" (WhatsApp-specific pages say 7 days)
- batch max 1000 updates
- mTLS: CN client.webhooks.fbclientcerts.com ; Meta outbound API CA meta-outbound-api-ca-2025-12.pem (replaced DigiCert cert expired Apr 15 2026)
- entry[].time may exist (int unix)

## Inbound webhook references (text.md cached 12-23, interactive.md cached 12-23, image.md live 12-24, unsupported.md cached 12-24)
- common: object "whatsapp_business_account"; entry[].id = Messaging account (WABA) ID; entry[].changes[].field "messages"; value.messaging_product "whatsapp"; value.metadata{display_phone_number, phone_number_id}; value.contacts[{profile{name, username?}, wa_id?, user_id, parent_user_id?, identity_key_hash?}]; value.messages[{from?, from_user_id, id, timestamp (string unix sec), type, <type>:{...}, context?, referral?}]
- text: text.body ; context{from,id,referred_product{catalog_id,product_retailer_id}} from Message business button; context{forwarded:true | frequently_forwarded:true}; referral{source_url, source_id, source_type:"ad", body, headline, media_type, image_url, video_url, thumbnail_url, ctwa_clid, welcome_message{text}} from Click-to-WhatsApp ad
- interactive: interactive{type:"button_reply", button_reply{id,title}} | {type:"list_reply", list_reply{id,title,description}} | {type:"product", product{...}} ; context{from: business display number, id: wamid of the message with button}
- image: image{caption, mime_type, sha256, id, url} ; url property released gradually from Nov 12 2025: lookaside.fbsbx.com/whatsapp_business/attachments/?mid=... query w/ access token; or GET /<MEDIA_ID> then GET url with token
- unsupported: type "unsupported", errors[{code:131051,title:"Message type unknown",message:"Message type unknown",error_data{details:"Message type is currently not supported."}}], unsupported{type: button|edit|errors|gif|group_invite|hsm|image|interactive|keep_in_chat|link_preview|list|location|media_placeholder|order|pin|poll_creation|poll_update|product|reaction}; 131060 "This message is currently unavailable."
- "Note that a WhatsApp user's ID and phone number may not always match."
- `from` values in examples are digits only (no +): "16505551234"

## Rate card saved: pages/usd-list-rates-2026-10-01.md (official CSV). service rate == utility rate in every market. NA 0.0034; India 0.0014; UK 0.022; Germany 0.055; Other 0.0077.

## Test number (sandbox doc developers.facebook.com/documentation/business-messaging/whatsapp/calling/sandbox, via Parallel search 2026-12-24)
- "Your sandbox test phone number can only exchange messages and calls with phone numbers on its recipient list" ; "You can add up to 5 recipient phone numbers." ; error "(#131030) Recipient phone number not in allowed list"
- older get-started (developers.secure.facebook.com mirror): "Creates a test business phone number ... which you can use to send free messages to up to 5 recipient phone numbers. Creates a pre-approved 'hello world' template." ; To field > "Manage phone number list"; recipient receives confirmation code in WhatsApp
- hello_world send body (Meta Postman collection + docs overview): {"messaging_product":"whatsapp","to":"<num>","type":"template","template":{"name":"hello_world","language":{"code":"en_US"}}}
- third-party claim: from real number error 131058 "Hello World templates can only be sent from the Public Test Numbers." [UNVERIFIED official]
- temp token: official "short-lived", "expire quickly ... every few hours"; third-party "about 24 hours" [UNVERIFIED]

## Meta Terms for WhatsApp Business Platform (facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform, Last Modified Sept 23 2026; cached 2026-12-24) -- pages/meta-terms.md
- 4.7 AI Providers: prohibited "when such technologies are the primary (rather than incidental or ancillary) functionality being made available for use" ; "you may retain an AI Provider as your Solution Provider. In such cases, you may not directly or indirectly allow WhatsApp Business Platform Data ... to be used to create, develop, train, or improve any machine learning or artificial intelligence systems, models, or technologies, including large language models" ; fine-tune exclusive-use model OK
- TechCrunch 2025-10-18: Meta confirmed it doesn't affect businesses using AI to serve customers (customer service bot ok)

## WhatsApp Business Messaging Policy (business.whatsapp.com/policy -> whatsappbusiness.com/policy/, cached 2026-12-24) -- pages/business-policy.md
- "You may only contact people on WhatsApp if: (a) they have given you their mobile phone number or username; and (b) you have received opt-in permission from the recipient"
- "You may only initiate conversations using an approved Message Template"
- "You may reply to a user message without use of a Message Template as long as it's within the 24-hour customer service window, which opens and resets with each user message. Outside the 24-hour customer service window, you may only send messages via approved Message Templates."
- "You may use automation when responding during the 24-hour window, but must also have available prompt, clear, and direct escalation paths. These escalation paths include: In-Chat Human Agent transfer; Phone number; Email; Web support (on the business website); In-store visits; or Support form"
- Must maintain business profile w/ support contact info; respect opt-out requests; don't share card numbers/IDs
## Opt-in (getting-opt-in.md live 2026-12-24)
- opt-in required before messaging; can be general (not WhatsApp-specific) per Nov 2024 policy update; must state the person is opting in + business name; methods: SMS, website, IVR, in person/paper
## Meta terms 4.1(b): must not share/transfer WhatsApp Business Platform Data to third parties except to a Solution Provider
## Template categorization (cached 2026-12-23) -- pages/template-categorization.md
- Utility = non-promotional AND (specific to/requested by user OR essential/critical). Examples: order management "Thank you! Your order {{order_number}} is confirmed..." ; "Continue a Conversation on WhatsApp": "Hi! I see you requested support via our {{online_chat}}. I am the virtual assistant on WhatsApp. How can I help?"
- Mixed content or unclear content ("{{1}}" only, "Congratulations!") => marketing
- Since Apr 9 2025: if you pick UTILITY and Meta decides MARKETING, template is approved as MARKETING (no rejection); can request review within 60 days
- Authentication templates: must use OTP button, no URLs/media/emojis, params <= 15 chars

## System user tokens (docs/business-management-apis/system-users/install-apps-and-generate-tokens cached 2026-12-24) -- pages/system-user-tokens.md
- Two types: Non-expiring ("Never expires", no refresh) vs Suggested Expiring ("Valid for 60 days", must refresh)
- "set_token_expires_in_60_days: ... Recommended. Expiring tokens are a security best practice. Some businesses must use expiring tokens. If this requirement applies to your business, omitting this parameter or setting it to false results in an error. All integrations should adopt expiring tokens"
- Refresh: GET https://graph.facebook.com/{ver}/oauth/access_token?grant_type=fb_exchange_token&client_id={app-id}&client_secret={app-secret}&set_token_expires_in_60_days=true&fb_exchange_token={token} -> {"access_token":"...","token_type":"bearer","expires_in":5183944}
- old token keeps working until it expires; revoke: GET /oauth/revoke?client_id&client_secret&revoke_token&access_token -> {"success":"true"}
- "forfeiting" if not refreshed within 60 days
## debug_token (docs/graph-api/reference/v27.0/debug_token cached 2026-12-23)
- GET /v27.0/debug_token?input_token={token} with app access token or app developer's user token ; fields data{app_id, application, expires_at, data_access_expires_at, is_valid, issued_at, scopes[], granular_scopes, user_id, error{code,message,subcode}}
## subscribed_apps (reference .md cached 2026-12-23; solution-providers docs)
- POST /{ver}/{WABA_ID}/subscribed_apps (Bearer) -> {"success": true} ; GET lists {data:[{whatsapp_business_api_data:{id,name,link}, override_callback_uri?}]} ; DELETE unsubscribes
- "To get Webhook events for a specific WABA, you need to explicitly subscribe to that WABA. You only need to subscribe to a WABA once" (older cloud-api reference page); partner docs: "You must individually subscribe to every Messaging account"
- error examples: 401 code 190 subcode 463 "Invalid OAuth access token"; 403 code 200; 404 code 803; 500 code 2 is_transient true
## hello_world (third-party API dumps: chatwoot issue #14816, pabbly docs; Meta community thread 1227223798328360)
- HEADER TEXT "Hello World"; BODY "Welcome and congratulations!! This message demonstrates your ability to send a WhatsApp message notification from the Cloud API, hosted by Meta. Thank you for taking the time to test with us."; FOOTER "WhatsApp Business Platform sample message"; language en_US; status APPROVED; category UTILITY; parameter_format POSITIONAL
- Error from a non-test number: {"error":{"message":"(#131058) Hello World templates can only be sent from the Public Test Numbers","type":"OAuthException","code":131058,"fbtrace_id":"..."}} (Meta developer community forum thread)
## Media (media.md cached 2026-12-23)
- GET /{ver}/{MEDIA_ID} -> {messaging_product,url,mime_type,sha256,file_size,id}; URL expires after 5 minutes; download GET url with Authorization: Bearer (fails without token; 404 -> re-fetch URL); webhook media IDs expire after 7 days; API-uploaded 30 days
- limits: image 5MB (jpeg/png/webp), audio 16MB, video 16MB, document 100MB; inbound >100MB -> 131052
## Account model evolution (cached 2026-12-23) -- pages/account-model-evolution.md
- WABA -> WhatsApp account (WAAC: phone numbers) + Messaging account (templates, billing, webhook subscriptions). "Existing WABA IDs remain the same and denote Messaging account IDs."
- Phase 1 GA: rolling out from Sept 23 2026, all businesses by mid-Oct 2026 - existing IDs/endpoints/tokens keep working
- Phase 2 (H1 2027): new Graph API version, WAAC ID introduced, messaging_account_id required for multi-Messaging-account setups, new whatsapp_account webhook topic
- Phase 3 (H1 2028): "All APIs that target a phone number ID in the endpoint path, or accept a phone number ID as a query parameter, must use WAAC IDs instead"
- webhook subscriptions continue under whatsapp_business_account topic using Messaging account ID (WABA ID)
- 2FA PIN deprecated for eligible Cloud API numbers
## Contextual reply: "context": {"message_id": "wamid..."} at top level of message body
## GET /{WABA_ID}/phone_numbers -> {data:[{verified_name, display_phone_number, id, quality_rating}]}
## WhatsApp changelog page latest entry May 12 2026 (not updated for H2 2026); Oct 8 2025: messaging limits portfolio-based, scaling path 2,000 instead of 1,000; v24+ status webhooks omit conversation object
## CallMeBot re-fetched live 2026-12-24 (maxAge 0): still "The bot is currently full..." number masked.

## CallMeBot extra (2026-12-24)
- FAQ (callmebot.com/faq, live fetch): "Recover APIKey" phrase to bot recovers key; "You can only send messages to yourself. This is like this to avoid spam."; text only (no files/images/groups)
- CallMeBot Postman docs (documenter.getpostman.com/view/20714522/UyrEiFgK): GET https://api.callmebot.com/whatsapp.php?phone=%2B34111111111&text=...&apikey=01234 ; 200 body: "<p>Message to: +346111111111<p>Text to send: This is a test<p><b>Message queued.</b> You will receive it in a few seconds."
- invalid key page (search excerpt of api.callmebot.com/whatsapp.php?apikey=1234567890...): "APIKey is invalid. Please create a new one or contact support if you lost it."
- apprise plugin (github.com/caronc/apprise apprise/plugins/callmebot.py, (c) 2026): "CallMeBot reports most failures with a 2xx code and an explanation in the page it returns." error phrases: "apikey is invalid", "account is paused" (send 'resume'), "permission denied", "not activated", "as spam", "too many requests", "there was an error"; OK phrase "message queued"; HTTP 203 & 208 = not sent; 503 too many requests
- acme.sh PR #7534 (2026-12-24): missing phone -> HTTP 201 "ERROR: phone parameter is <b>missing</b>"; over rate limit -> "added into the queue" (sent later)
- third-party: "You have 0 messages left ... Message not sent" seen since 2026-11-13 (github camposwebpersonal/gestao-atividades PR #4) => quota exists [UNVERIFIED]
- third-party limits: "25 messages in 240 minutes" (2021 blog lucstechblog); "140 messages/day per phone number" (github atnovix readme) [UNVERIFIED, no official number]
- Activation number shown historically +34 644 61 71 89 (third-party readme) but official page currently masks it: "bot is currently full"
## Template param error (StackOverflow 75117117 & 79342462): HTTP 400 {"error":{"message":"(#100) Invalid parameter","type":"OAuthException","code":100,"error_data":{"messaging_product":"whatsapp","details":"Param text cannot have new-line/tab characters or more than 4 consecutive spaces"},"error_subcode":2494073,"fbtrace_id":"..."}}
## Template pacing (template-pacing.md cached 2026-12-22): message_status "accepted" | "held_for_quality_assessment"; held messages dropped -> status failed code 132015 if template paused
## Dev vs Live mode: official "Make sure your app is in Live mode; some webhooks will not be sent if your app is in Dev mode."; echo-bot page: "messages test webhooks work in both modes"; n8n community (2026-08/09): real inbound messages only after app switched to Live (needs privacy policy URL, no App Review) + POST /{WABA}/subscribed_apps
## wa_id mismatch: Argentina inbound from=549XXXXXXXXXX; test-number allow-list needs 54 + 10 digits without the 9 (131030 otherwise) - Meta community threads 1534463230685598, 962454159870233; chatwoot issue #13932. Brazil: inbound may lack 9th digit (12 digits) vs 13 in list. Production (non-test) numbers: Meta accepts both forms and returns canonical wa_id.
## Experiment: /tmp/claude-0/s/096977211894/scratchpad/wa-experiment (wa-cloud.mjs, wa-webhook-server.mjs, wa.test.mjs) 7/7 pass on Node v22.24.0; graph.facebook.com NOT reachable from sandbox (proxy 403) so no live API test.
