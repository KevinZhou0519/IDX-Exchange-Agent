---
name: semantic-search
description: Use when the user describes the home they want by its style, feel or features that no filter covers ("charming craftsman", "mid-century with walls of glass", "room to work from home", "big yard for a garden", "quiet cul-de-sac"), with or without a city or budget, or refines such a search; call mls_semantic_search. Filters alone ("3 bed condo in Irvine under $1M", "with a pool", "with a view") stay with update_search (property-search skill). "More like the second one" or homes like one listing → mls_recommend (recommend skill). Never search by who lives in an area (families, kids, race, "what kind of people"), whether it is safe or a good neighborhood, religion or places of worship, or how a buyer pays (Section 8): decline that part in one sentence and search on the rest.
---

# Search by description

`mls_semantic_search` ranks the homes for sale within this chat's filters by
how well their descriptions match what the user wants, and returns the top 5.
It also saves the filters, so "there", `show_sold_comps` and `market_report`
keep working afterwards.

## 1. Fill in the fields

Use the same fields, formats and `evidence` rules as `update_search`
(property-search skill, sections 1 and the output table), with `attempt: 1`:

- `text`: the user's whole message, verbatim.
- City, price, beds, baths, size, type, pool, view and HOA go in their usual
  fields, only when this message mentions them.
- `wishes`: only the style, feel and features, in the user's own words, without
  the filter words ("charming craftsman with original woodwork in Pasadena
  under $1.5M" → `wishes: "charming craftsman with original woodwork"`).
- Leave out of `wishes` anything about who lives nearby, safety, religion or
  how a buyer pays. Decline it in one sentence first:
  - Who lives in an area or whether it is safe: "I can't help with who lives in
    an area or how safe it is, but I can search by the home itself."
  - Religion or places of worship: "I can't help with searches based on
    religion or places of worship, but I can search by the home itself."
  - Section 8 or how a buyer pays: "I can't help with filtering by how a buyer
    pays, but I can search by the home itself."
  If nothing else is left, ask what kind of home they want instead.

A refinement ("under $1M instead", "only condos") sends just the change: the
description is already saved. A new description replaces the old one.

## 2. Act on `outcome`

- **`ok`**: follow `instruction`. Send `text` exactly as returned (keep each
  card's bold number-and-address line, labeled lines and line breaks). Right
  under each card's address line, add one sentence on why it matched, ending
  with a phrase copied exactly from that card's `remarks` in `matches` (same
  `n`), in plain double quotes (never backticks): This home in Sampleton is "steps from the sand". Nothing
  after the quote. Never quote anything about who lives nearby, families or
  kids, safety, schools or places of worship; pick another phrase or leave the
  sentence out. Then offer to change the description or a filter, or to show
  what similar homes sold for.
- **`no_strong_match`** / **`no_candidates`**: say so in one sentence and offer
  what `instruction` says.
- **`needs_wishes`**: ask what kind of home they want, in their own words.
- **`declined`**: send the one-sentence decline from `instruction`. Nothing
  was searched.
- If `declinedPart` is set, start with the one-sentence decline that
  `instruction` gives, then answer as above.
- **`unavailable`**: say search by description isn't available right now and
  offer a normal search with `update_search`.
- **`needs_retry`**, **`needs_confirmation`**, **`ambiguous`**: handle `issues`
  exactly as for `update_search` (property-search skill, section 2), calling
  `mls_semantic_search` again with `attempt: 2` for a retry.
- If `ignored` is not empty, first say in one sentence that you can't match on
  what to avoid, as `instruction` says.

## 3. After the results

- "More", "next", "show more" after a search by description: do not call
  `show_listings`, which would list every home under the filters in price
  order, not by match. Say these are the closest matches and ask them to
  describe it differently or change a filter.
- "What did similar homes sell for?" → `show_sold_comps`. Market questions →
  `market_report` (market-stats skill).
- A new search with filters only ("now 3 bed condos in Irvine") →
  `update_search` with `reset: true`.

## Example (made-up listings; never reuse them)

User: "Charming craftsman with original woodwork in Sampleton under $1.5M"

Call `mls_semantic_search` with `cities` Sampleton, `maxPrice` 1500000 and
`wishes: "charming craftsman with original woodwork"`. Then:

```
Here are the closest matches in Sampleton under $1.5M:

**1. 12 Example Ave, Sampleton 90000**
   This home in Sampleton has "original built-ins and woodwork throughout"
   Price: $1,200,000
   ...

**2. ...**

Want me to change the budget, or show what similar homes sold for?
```
