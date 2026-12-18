# Schema annotations: the columns the agent uses

Two MySQL tables in `idx_exchange`, read only by the read-only user `idx_user`.
Every query is parameterized and built in `packages/core/src/sql.ts` or
`market-sql.ts`. Listing queries return at most one page of homes (5); sold
comparables at most 50 rows. This lists only the columns the agent reads, what
each one holds, how it is used, and the quirks found while building it.

## `rets_property`: homes for sale now

| Column | Holds | Used for | Notes |
|---|---|---|---|
| `L_ListingID` | Internal listing id | Joining, saved cards ("the second one"), vectors | Unique; never shown to users |
| `L_DisplayId` | MLS number | Card `Listing:` line, "MLS# …" lookups | Shown in backticks so WhatsApp doesn't make it a phone link |
| `L_Address` | Street address | Card header, address lookups (`LIKE`) | Cards print "street, City ZIP" |
| `L_City` | City | City filter, market supply, recommend "same place" | Matched against the vocabulary with aliases and typo fixes |
| `L_Zip` | ZIP code | Card header; same-ZIP scoring in big cities | |
| `L_SystemPrice` | Current asking price | Price filter, sorting (cheapest first), price check | |
| `PreviousListPrice` | Earlier asking price | "(reduced from $…)" on cards | Shown only when higher than the current price |
| `L_Keyword2` | Bedrooms | Beds filter, beds facet (5+ grouped) | The name doesn't say it; confirmed from the data |
| `LM_Dec_3` | Bathrooms | Baths filter, cards | Decimal (e.g. 2.5) |
| `LM_Int2_3` | Living area, sq ft | Size filter, $/sq ft in the price check | |
| `L_Type_` | Property sub-type | Type filter, facets, recommend (same type only) | Values like `SingleFamilyResidence`, `Condominium`, `Townhouse` |
| `AssociationFee` | HOA fee per month | Max-HOA filter, cards, price-check HOA side | `0` = no HOA; NULL = not listed |
| `PoolPrivateYN` | Private pool | Pool filter, cards, price-check pool side | `'1'` yes, `''` no, NULL unknown |
| `ViewYN` | Has a view | View filter, cards, price-check view side | Same coding as the pool |
| `YearBuilt` | Year built | Cards, price-check age side | |
| `LotSizeSquareFeet` | Lot size, sq ft | Details view, price-check lot side | |
| `StoriesTotal` | Number of stories | Details view | |
| `GarageYN`, `AttachedGarageYN` | Garage, attached garage | Details view | No garage-space count in this table |
| `FireplaceYN` | Fireplace | Details view | |
| `DaysOnMarket` | Days listed | Cards | |
| `PhotoCount` | Number of photos | Cards | The photo URLs (`L_Photos`) are not used yet |
| `L_Remarks` | Agent's description | Card description, search by description (embedded), why-it-matched quotes | Contact details are stripped before showing |
| `LMD_MP_Latitude`, `LMD_MP_Longitude` | Location | Price check: similar homes sold within 1–3 miles | |

## `california_sold`: closed sales

| Column | Holds | Used for | Notes |
|---|---|---|---|
| `ClosePrice` | Sale price | Market medians, sold comps, price check | Ratios to list price outside 0.5–2.0 are dropped as errors |
| `ListPrice`, `OriginalListPrice` | Asking price at sale / at first listing | Sale-to-list %, sold over asking, sold after a price cut | |
| `CloseDate` | Sale date | Report window, by-month trend | Future dates are ignored (`<= CURDATE()`) |
| `City`, `PostalCode` | Place | Market report by city and ZIP | |
| `PropertySubType` | Type of home | Market report by type, comps | Same values as `L_Type_` |
| `LivingArea` | Sq ft | $/sq ft | |
| `DaysOnMarket` | Days to sell | Median days on market | |
| `BedroomsTotal`, `BathroomsTotalInteger` | Beds, baths | Sold comps during a search | |
| `UnparsedAddress` | Address | Sold comps list | |
| `Latitude`, `Longitude` | Location | Price check radius | |
| `PoolPrivateYN`, `ViewYN`, `YearBuilt`, `LotSizeSquareFeet`, `AssociationFee` | Features | Price-check Advantages / Disadvantages | Fill rates: pool 93%, view 91%, year 100%, lot 93%, HOA 77%; a side is compared only when 5+ sales record it |

## Rules that hold everywhere

- Read only: the agent's MySQL user can only `SELECT`.
- No user text is ever pasted into SQL; values go in as parameters.
- No bulk export: a reply shows one page of 5 homes, sold comps at most 50
  rows, an email at most one page of homes.
- Fair Housing: no column about people, schools or safety is used, and
  remarks about them are never quoted.
