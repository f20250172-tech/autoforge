---
id: check-address-at-connect-time
title: Checking an address and then connecting to it are two lookups
applies: [http, web-content, workflows]
kinds: [any]
severity: medium
source: review 2026-12-25, forge-security 6; verification forge-security, confirmed 6
---
## Mistake
A tool looked up a host name, saw a public address and then called its HTTP client, which looked the name up again. The owner of that name answered 127.0.0.1 the second time (DNS rebinding), and the tool read an internal page. One of its three request paths was protected; the other two were not.

## Rule
- Send every request to an address from a model, web page, visitor or workflow through one shared outbound module.
- Check the address inside the connection's own lookup, so that the address checked is the address connected to.
- Repeat the check on every redirect hop, and drop the caller's headers when a redirect leads to another site.
- Refuse private, loopback, link-local and metadata addresses in every spelling: decimal, hex, short, IPv4-mapped IPv6, NAT64.
- Limit time, redirects and the size after decompression.

## Counter-case
Owners do reach their own services on purpose, such as a local model server or search engine. Addresses the owner entered in the settings must work, and an explicit setting may allow local targets. The block is for addresses that somebody else supplied.

## Check
- Given a name that resolves first to a public address and then to 127.0.0.1, when it is fetched, then no request reaches 127.0.0.1.
- Given a public page that redirects to 169.254.169.254, when it is fetched, then the redirect is refused.
- Given a local server address in the owner's settings, when it is used, then the request succeeds.
