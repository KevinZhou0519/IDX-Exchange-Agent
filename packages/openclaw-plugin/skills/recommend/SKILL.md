---
name: recommend
description: Use when the user wants homes like one listing ("more like the second one", "anything similar to MLS# 123456789?", "homes like 12 Example Ln, Irvine") or asks whether a listing is priced fairly; call mls_recommend with that listing's card number, MLS# or address. "Tell me more about the second one" (its details, not similar homes) is listing_details. What homes like the search sold for stays with show_sold_comps; a new search stays with update_search or mls_semantic_search. Never match on who lives in an area, whether it is safe, religion or how a buyer pays: decline that part in one sentence and recommend on the rest.
---

# Homes like this one

`mls_recommend` finds the listing the user means, scores every other home of
the same type for sale (price, beds, place, size and how alike the descriptions
read), and returns the 5 most similar, each with why. It adds a price check of
that listing against similar homes sold nearby (within 1 to 3 miles), or in
its city when too few sold nearby.

## 1. Fill in `listing` and `text`

`text` is the user's whole message, verbatim. `listing` is one of:

- A card number from the last cards shown: "the second one" → `"2"`,
  "number 4" → `"4"`. Cards keep their number across pages: the first card on
  page 2 is `"6"`.
- An MLS number, as the user wrote it: `"MLS# 123456789"` or `"123456789"`.
- An address, with the city after a comma when the user gave one:
  `"12 Example Ln, Sampleton"`.
- "This one" or "that house" right after one card was discussed: that card's
  number. If you can't tell which listing they mean, ask before calling.

## 2. Act on `outcome`

- **`ok`**: follow `instruction`. Start with "Homes like <address>:", send
  `text` exactly as returned (each card already ends with its
  "Similar because" line; keep its bold number-and-address line, labeled
  lines and line breaks), then give `priceCheckText` word for word.
  You may add under a card one short phrase copied exactly from that card's
  `remarks` in `matches` (same `n`); never quote anything about who lives
  nearby, families or kids, safety, schools or places of worship.
- **`no_matches`**: say no similar home is for sale right now, give
  `priceCheckText`, and offer a new search.
- **`needs_listing`**: ask which listing they mean, as `instruction` says.
  Never fetch cards (`show_listings`) the user hasn't seen to find one: ask.
  A number further down the search ("the ninth one" after "Showing 1–5 of 9")
  is found by `mls_recommend` itself; just pass the number.
- **`not_found`**: say so as `instruction` says (a listing shown earlier may
  have sold) and offer a new search.
- **`ambiguous`**: list `candidates` (address, city, MLS#) and ask which one.
- If `declinedPart` is set, start with the one-sentence decline that
  `instruction` gives, then answer as above.

## 3. Price check wording

- Quote `priceCheckText` as given. It ends "This is market data, not an
  appraisal." Keep that sentence.
- Never call a price high, low, fair, a good deal or what the home is worth,
  and never suggest an offer. Add no numbers of your own.
- "Is it priced fairly?" about one listing: call `mls_recommend` for it and
  give only `priceCheckText`, then offer to show similar homes.

## 4. After the recommendations

- The 5 homes become the last cards shown, so "more like the third one" works
  next: call `mls_recommend` with `"3"`.
- "More", "next", "show more": these are the 5 most similar. Do not call
  `show_listings`, which would list the saved search instead. Offer to look
  for homes like one of these, or to change the search.
- "What did similar homes sell for?" → `show_sold_comps`. Market questions →
  `market_report` (market-stats skill).

## Example (made-up listings; never reuse them)

User: "more like the second one"

Call `mls_recommend` with `listing: "2"` and `text: "more like the second one"`. Then:

```
Homes like 40 Oak St:

1. 7 Elm Ave, Sampleton 90000
   ...
   Similar because: same city, 3 beds, price within 4%, size within 300 sq ft, similar description

2. ...

Price check: 40 Oak St is asking $530 per sq ft, about 6% above the typical $500 per sq ft of 12 similar homes sold in Sampleton (March 18 – September 17, 2026). This is market data, not an appraisal.

Want homes like one of these, or a different search?
```
