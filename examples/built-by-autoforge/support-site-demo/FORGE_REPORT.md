# Build report: Willow & Wick

**Verified** — every check listed below ran and passed.

- Built: 2026-12-25 07:14 UTC
- Mode: customised from the tested blueprint `support-site@1.0.0`
- Model calls: 1 successful, 1 failed and retried elsewhere, about 5,230 tokens
- Models that wrote this project: gemini/gemini-flash-lite-latest (1)

## Request

> A website for "Willow & Wick", a small studio that makes scented candles and gift boxes. Every visitor is greeted by a customer-support chat that answers questions and can hand over to a person. The owner gets a WhatsApp notification for every new visitor, chat, enquiry and order, and customers get replies and progress updates on WhatsApp. Customers can follow the progress of their order on the website, and a customer database keeps every visitor, conversation, enquiry and order.

## Checks

| Check | Result | Time |
|---|---|---|
| tests | passed | 15.1 s |
| smoke | passed | 0.9 s |

Tests: 653 passed, 0 failed.

## What you still need to do

- [ ] Read `README.md`.
- [ ] Read `docs/WHATSAPP.md`.
- [ ] Read `docs/DEPLOY.md`.
- [ ] Read `docs/ADMIN.md`.

## How to run

```bash
cd "<project folder>"
node server.js
```

Then open http://localhost:8080 (set `PORT` to change the port).
