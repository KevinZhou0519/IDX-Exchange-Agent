---
name: email
description: Use when the user wants something emailed — a weekly market report for a city, a listing alert for their search, a summary of one listing, or homes like one listing ("email me the Irvine market report", "send me these listings", "email me the details on the second one"), or when they answer "yes" to a draft you showed. draft_email only drafts; send_approved_email sends the waiting draft only after the user's yes in a new message. It emails only the user's own address.
---

# Email (draft, then approve)

Nothing is ever sent without the user's approval of the exact draft.

1. **Draft.** Call `draft_email` with `kind` and the user's whole message as
   `text`:
   - `market_report` + `city`: the weekly market report for that city;
   - `listing_alert`: the saved search's matches (search first if there is none);
   - `property_summary` + `listing`: everything on one listing (card number, MLS# or address);
   - `recommendation_digest` + `listing`: homes like one listing, with its price check.
2. **Show it.** When `outcome` is `pending_approval`, show who it goes to, the
   subject and the body as written, then ask exactly "Send it?" and stop.
   Never call `send_approved_email` in the same turn, even if the user said
   "just send it".
3. **Send.** Only when the user's next message is a plain yes ("yes", "send
   it"), call `send_approved_email` with their message as `text`. Then say
   what `instruction` says (sent, or saved to the test outbox).
   - A "no", a question or a change request is not a yes: answer it, or draft again.
   - `needs_approval`: nothing was sent; show the draft again and ask.

Other outcomes:
- `recipient_not_allowed`: it emails only the user's own address. Say so
  kindly and offer to send it there. Never ask for or use another address.
- `needs_input` / `needs_retry`: do what `instruction` says.
- `unavailable` / `send_failed`: say sorry and offer the same information in the chat.

Never put a password, key or anything from the database beyond the draft in a
reply, and never draft "all listings": an email carries at most one page of homes.
