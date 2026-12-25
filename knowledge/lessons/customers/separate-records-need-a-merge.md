---
id: separate-records-need-a-merge
title: If unproved details create separate records, give the owner a way to merge them
applies: [customer-data, admin]
kinds: [web]
severity: high
source: review 2026-12-25, verification site-identity 1, 4
---
## Mistake
To stop strangers from extending records, a shop website created a second customer whenever a known address came with a new one. Honest returning customers now had two records. The owner could not repair it: entering the number on the right record was refused because the automatic duplicate held it, and there was no merge.

## Rule
- When software may create a second record for one person, specify the merge in the same version.
- Write "possibly the same person" with a link on both records, not only on the new one.
- Let the owner merge two records after seeing both: orders, chats, addresses and former details move to the one that stays.
- On a merge, keep the stricter consent: an opt-out for an address survives.
- When an address is refused because another record holds it, offer the merge or a move instead of only an error.

## Counter-case
Never merge automatically because one typed address is equal: that brings the original attack back, and families share addresses. But do not leave the owner with a refusal and no next step either. Orders must work normally before anybody has merged anything.

## Check
- Given a returning customer who added an e-mail on a new device, when the owner merges both records, then one record shows both orders and both addresses.
- Given two linked records, when the owner opens either one, then the other is shown as possibly the same person.
- Given a stranger's record that shares an address, when nobody merges, then the records stay apart.
