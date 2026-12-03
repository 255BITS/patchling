# NanoGPT referral revenue

**Baseline as of 2026-12-03 UTC.** Lifetime earnings and earnings by calendar month are unknown. The public sites establish which codes they send. A dated NanoGPT statement covering those codes is still needed to measure the credits.

## Which codes to count

| Site | Signup link code | OAuth `invitation_code` | Source |
| --- | --- | --- | --- |
| patchling.app | `FXrrGWE4` | `FXrrGWE4` | [Landing page](https://github.com/255BITS/patchling/blob/9e08992e1e3e24bfe1a141a7b9753a4ad1350d7b/landing/index.html#L443), [sign-in handler](https://github.com/255BITS/patchling/blob/9e08992e1e3e24bfe1a141a7b9753a4ad1350d7b/landing/index.html#L1191-L1206) |
| Patchling examples | `FXrrGWE4` | `FXrrGWE4` | [README](https://github.com/255BITS/patchling-examples/blob/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/README.md#L5), [relevance demo](https://github.com/255BITS/patchling-examples/blob/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/relevance.html#L235) |
| nanoodle editor and play | `mgzwtqjw` | `W3x83yU3` | [Signup link](https://github.com/nanoodlecom/nanoodle/blob/7caa14551fdaf93307a090325ac1f3fa0eb5c7ea/index.html#L1467), [editor OAuth](https://github.com/nanoodlecom/nanoodle/blob/7caa14551fdaf93307a090325ac1f3fa0eb5c7ea/index.html#L23963), [play OAuth](https://github.com/nanoodlecom/nanoodle/blob/7caa14551fdaf93307a090325ac1f3fa0eb5c7ea/play.html#L18133) |

The examples switched signup links from `mgzwtqjw` to `FXrrGWE4` on July 5, 2026. An account referred via the older link can still earn credits today. Count each distinct code once. Both the current and historical sharing prevent a reliable site-by-site split from code totals alone. [Examples change](https://github.com/255BITS/patchling-examples/commit/9dc4b9a5378bb8873b38959fc97e75c4025293e8)

## When OAuth earns credit

NanoGPT can attribute a new account when the user approves the app within one hour of account creation, has no prior referrer, and accepts the referral on the consent screen. Returning users keep their existing attribution. Sign-in alone earns no commission. Eligible paid usage or a paid subscription can generate credits later, including when the referred account spends through another app. The OAuth callback does not report whether attribution succeeded. [NanoGPT OAuth rules](https://docs.nano-gpt.com/api-reference/miscellaneous/oauth-pkce#referral-attribution) · [NanoGPT billing FAQ](https://nano-gpt.com/support)

## How to measure the baseline

1. Record the cutoff in UTC and the lifetime credited amount in each original currency. Verify which codes the totals cover. Use account-wide figures only if their scope matches these codes, and label any known distribution outside the three properties. [NanoGPT referrals](https://nano-gpt.com/invitations)
2. Sum the posted referral credits by UTC calendar month and currency through the same cutoff. Include usage and subscription credits. Label the current month as partial. NanoGPT posts credits in daily batches. [Referrer credits in Usage](https://nano-gpt.com/usage/month?filter=referrer-credits)
3. Reconcile each currency’s monthly sum to its lifetime total. Report gaps in the available history, and enter zero only for months with verified complete coverage and no credits.
