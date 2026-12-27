# Live warehouse audit tracking

Started: December 27, 2026

Auditor: Alisha

Source: December 26, 2026 location audit with ChatGPT (`Floor_Audit_v3.csv`) and its remaining-audit checklist.

## How to record checks

- Keep a rapid in-chat note of each bin or SKU result as Alisha calls it out. Do not write to this file after every check. Merge all recorded results into this file in one batch when Alisha says stop or finish. Prioritize speed during the live audit.

- Read the checklist one entry at a time, in order.
- Change `Checked` from `No` to `Yes` only after Alisha confirms the physical check.
- Record what she confirms in `Result`, including the actual SKU, quantity, or that the item is missing or the bin is empty. Record the time in `Checked at`.
- If an entry is skipped or unclear, leave `Checked` as `No` and explain why in `Result`.
- Suggested SKU corrections are unconfirmed. Confirm each one against the physical item.
- Start the large-item location audit after the first checklist is complete.
- This file records audit findings. Updating it does not change inventory locations or stock counts in Floor.

## Current bay layout

- Correction from December 27, 2026: Bay 1 has only two bins, row 1 bin 1 and row 2 bin 1. Both are empty.
- Bay 1 and Bay 9 are the single-bin bays.
- The December 26 audit also recorded entries for Bay 1, rows 3 and 4, and listed row 5 as unchecked. Those entries remain below pending clarification.

## 1. Unchecked bins and unrecognized SKUs

12 bins were not included in the December 26 audit. Another 81 audit lines contained unrecognized SKU codes. Repeated occurrences of the same unrecognized code in the same bin are grouped, with the number of occurrences shown.

| # | Bin | Recorded SKU | Flag or gap | Checked | Result | Checked at |
|---:|---|---|---|---|---|---|
| 1 | Bay 1, row 1, bin 1 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | Yes | Empty; nothing in the bin. | 2026-12-27 12:07 PM PST |
| 2 | Bay 1, row 2, bin 1 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | Yes | Empty; nothing in the bin. | 2026-12-27 12:08 PM PST |
| 3 | Bay 1, row 3, bin 1 | 999226 | Unrecognized SKU; suggested correction 99922 (unconfirmed). | No | | |
| 4 | Bay 1, row 3, bin 1 | 999225 | Unrecognized SKU; suggested correction 99922 (unconfirmed). | No | | |
| 5 | Bay 1, row 3, bin 1 | 999922 | Unrecognized SKU; ambiguous, could be 99992 or 99922 (unconfirmed). | No | | |
| 6 | Bay 1, row 3, bin 1 | 999911 | Unrecognized SKU; ambiguous, could be 99991 or 99911 (unconfirmed). | No | | |
| 7 | Bay 1, row 4, bin 1 | 998977 | Unrecognized SKU; suggested correction 99897 (unconfirmed). | No | | |
| 8 | Bay 1, row 4, bin 1 | 998996 | Unrecognized SKU; suggested correction 99899 (unconfirmed). | No | | |
| 9 | Bay 1, row 4, bin 1 | 998994 | Unrecognized SKU; suggested correction 99899 (unconfirmed). | No | | |
| 10 | Bay 1, row 4, bin 1 | 998922 | Unrecognized SKU; suggested correction 99892 (unconfirmed). | No | | |
| 11 | Bay 1, row 4, bin 1 | 998911 | Unrecognized SKU; suggested correction 99891 (unconfirmed). | No | | |
| 12 | Bay 1, row 4, bin 1 | 9998877 | Unrecognized SKU; ambiguous, could be 99988 or 99887 (unconfirmed). | No | | |
| 13 | Bay 1, row 5, bin 1 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |
| 14 | Bay 2, row 1, bin 1 | 115166 | Unrecognized SKU; suggested correction 11516 (unconfirmed). | No | | |
| 15 | Bay 2, row 2, bin 2 | 123377 | Unrecognized SKU; suggested correction 12337 (unconfirmed). | No | | |
| 16 | Bay 2, row 2, bin 2 | 120036 | Unrecognized SKU; suggested correction 12003 (unconfirmed). | No | | |
| 17 | Bay 2, row 2, bin 2 | 114498 | Unrecognized SKU; suggested correction 11449 (unconfirmed). | No | | |
| 18 | Bay 2, row 3, bin 1 | 119998 | Unrecognized SKU; suggested correction 11999 (unconfirmed). | No | | |
| 19 | Bay 2, row 3, bin 1 | 12144 ×2 | Unrecognized SKU; no matching Floor SKU found. | No | | |
| 20 | Bay 2, row 3, bin 1 | 120011 | Unrecognized SKU; suggested correction 12001 (unconfirmed). | No | | |
| 21 | Bay 2, row 3, bin 1 | 12784 | Unrecognized SKU; no matching Floor SKU found. | No | | |
| 22 | Bay 2, row 3, bin 1 | 121399 | Unrecognized SKU; suggested correction 12139 (unconfirmed). | No | | |
| 23 | Bay 2, row 3, bin 1 | 121141 | Unrecognized SKU; suggested correction 12114 (unconfirmed). | No | | |
| 24 | Bay 2, row 3, bin 1 | 120110 | Unrecognized SKU; suggested correction 12011 (unconfirmed). | No | | |
| 25 | Bay 2, row 3, bin 2 | 121146 | Unrecognized SKU; suggested correction 12114 (unconfirmed). | No | | |
| 26 | Bay 2, row 3, bin 2 | 99448 | Unrecognized SKU; no matching Floor SKU found. | No | | |
| 27 | Bay 2, row 3, bin 2 | 121446 | Unrecognized SKU; no matching Floor SKU found. | No | | |
| 28 | Bay 2, row 3, bin 2 | 122146 | Unrecognized SKU; suggested correction 12214 (unconfirmed). | No | | |
| 29 | Bay 2, row 3, bin 2 | 111467 | Unrecognized SKU; ambiguous, could be 11146 or 11467 (unconfirmed). | No | | |
| 30 | Bay 2, row 4, bin 1 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |
| 31 | Bay 2, row 4, bin 2 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |
| 32 | Bay 2, row 5, bin 1 | 122006 | Unrecognized SKU; suggested correction 12200 (unconfirmed). | No | | |
| 33 | Bay 2, row 5, bin 2 | 122445 | Unrecognized SKU; suggested correction 12244 (unconfirmed). | No | | |
| 34 | Bay 3, row 1, bin 1 | 119888 | Unrecognized SKU; suggested correction 11988 (unconfirmed). | No | | |
| 35 | Bay 3, row 2, bin 2 | 991116 | Unrecognized SKU; suggested correction 99111 (unconfirmed). | No | | |
| 36 | Bay 3, row 2, bin 2 | 120050 | Unrecognized SKU; suggested correction 12005 (unconfirmed). | No | | |
| 37 | Bay 3, row 3, bin 2 | 121107 | Unrecognized SKU; suggested correction 12110 (unconfirmed). | No | | |
| 38 | Bay 3, row 4, bin 2 | 111898 | Unrecognized SKU; suggested correction 11898 (unconfirmed). | No | | |
| 39 | Bay 3, row 5, bin 2 | 999669 | Unrecognized SKU; suggested correction 99966 (unconfirmed). | No | | |
| 40 | Bay 3, row 5, bin 2 | 121388 | Unrecognized SKU; suggested correction 12138 (unconfirmed). | No | | |
| 41 | Bay 3, row 5, bin 2 | 999322 | Unrecognized SKU; suggested correction 99932 (unconfirmed). | No | | |
| 42 | Bay 4, row 1, bin 1 | 119996 | Unrecognized SKU; suggested correction 11999 (unconfirmed). | No | | |
| 43 | Bay 4, row 2, bin 2 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |
| 44 | Bay 4, row 3, bin 2 | 122392 | Unrecognized SKU; suggested correction 12239 (unconfirmed). | No | | |
| 45 | Bay 4, row 3, bin 2 | 122506 | Unrecognized SKU; suggested correction 12250 (unconfirmed). | No | | |
| 46 | Bay 4, row 4, bin 2 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |
| 47 | Bay 5, row 1, bin 2 | 122551 | Unrecognized SKU; suggested correction 12255 (unconfirmed). | No | | |
| 48 | Bay 5, row 2, bin 1 | 125067 | Unrecognized SKU; suggested correction 12506 (unconfirmed). | No | | |
| 49 | Bay 5, row 3, bin 1 | 11356 ×2 | Unrecognized SKU; no matching Floor SKU found. | No | | |
| 50 | Bay 5, row 4, bin 2 | 12953 | Unrecognized SKU; no matching Floor SKU found. | No | | |
| 51 | Bay 5, row 5, bin 1 | 999725 | Unrecognized SKU; ambiguous, could be 99972 or 99725 (unconfirmed). | No | | |
| 52 | Bay 5, row 5, bin 1 | 122337 | Unrecognized SKU; suggested correction 12233 (unconfirmed). | No | | |
| 53 | Bay 5, row 5, bin 1 | 999752 | Unrecognized SKU; ambiguous, could be 99975 or 99752 (unconfirmed). | No | | |
| 54 | Bay 5, row 5, bin 2 | 120133 | Unrecognized SKU; suggested correction 12013 (unconfirmed). | No | | |
| 55 | Bay 6, row 1, bin 1 | 114499 | Unrecognized SKU; suggested correction 11449 (unconfirmed). | No | | |
| 56 | Bay 6, row 1, bin 2 | 125244 | Unrecognized SKU; suggested correction 12524 (unconfirmed). | No | | |
| 57 | Bay 6, row 1, bin 2 | 124882 | Unrecognized SKU; suggested correction 12488 (unconfirmed). | No | | |
| 58 | Bay 6, row 4, bin 1 | 118892 | Unrecognized SKU; suggested correction 11889 (unconfirmed). | No | | |
| 59 | Bay 6, row 4, bin 2 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |
| 60 | Bay 7, row 1, bin 1 | 120008 | Unrecognized SKU; suggested correction 12000 (unconfirmed). | No | | |
| 61 | Bay 7, row 1, bin 2 | 125009 | Unrecognized SKU; suggested correction 12500 (unconfirmed). | No | | |
| 62 | Bay 7, row 1, bin 2 | 122707 | Unrecognized SKU; suggested correction 12270 (unconfirmed). | No | | |
| 63 | Bay 7, row 2, bin 2 | 114966 | Unrecognized SKU; suggested correction 11496 (unconfirmed). | No | | |
| 64 | Bay 7, row 2, bin 2 | 9990955 | Unrecognized SKU; ambiguous, could be 99909 or 99095 (unconfirmed). | No | | |
| 65 | Bay 7, row 2, bin 2 | 114494 | Unrecognized SKU; suggested correction 11449 (unconfirmed). | No | | |
| 66 | Bay 7, row 3, bin 1 | 123778 ×5 | Unrecognized SKU; suggested correction 12378 (unconfirmed). | No | | |
| 67 | Bay 7, row 3, bin 2 | 125510 | Unrecognized SKU; suggested correction 12551 (unconfirmed). | No | | |
| 68 | Bay 7, row 4, bin 1 | 119957 | Unrecognized SKU; suggested correction 11995 (unconfirmed). | No | | |
| 69 | Bay 7, row 5, bin 1 | 112028 | Unrecognized SKU; ambiguous, could be 11202 or 12028 (unconfirmed). | No | | |
| 70 | Bay 8, row 1, bin 1 | 117775 | Unrecognized SKU; suggested correction 11777 (unconfirmed). | No | | |
| 71 | Bay 8, row 1, bin 1 | 111502 | Unrecognized SKU; ambiguous, could be 11150 or 11502 (unconfirmed). | No | | |
| 72 | Bay 8, row 1, bin 2 | 119992 | Unrecognized SKU; suggested correction 11999 (unconfirmed). | No | | |
| 73 | Bay 8, row 3, bin 1 | 122017 | Unrecognized SKU; suggested correction 12201 (unconfirmed). | No | | |
| 74 | Bay 8, row 3, bin 1 | 999105 | Unrecognized SKU; ambiguous, could be 99910 or 99105 (unconfirmed). | No | | |
| 75 | Bay 8, row 3, bin 1 | 998000 | Unrecognized SKU; suggested correction 99800 (unconfirmed). | No | | |
| 76 | Bay 8, row 3, bin 1 | 114486 | Unrecognized SKU; suggested correction 11448 (unconfirmed). | No | | |
| 77 | Bay 8, row 3, bin 1 | 116700 | Unrecognized SKU; suggested correction 11670 (unconfirmed). | No | | |
| 78 | Bay 8, row 3, bin 1 | 117677 | Unrecognized SKU; suggested correction 11767 (unconfirmed). | No | | |
| 79 | Bay 8, row 3, bin 1 | 114487 | Unrecognized SKU; suggested correction 11448 (unconfirmed). | No | | |
| 80 | Bay 8, row 3, bin 1 | 997992 | Unrecognized SKU; suggested correction 99799 (unconfirmed). | No | | |
| 81 | Bay 8, row 4, bin 1 | 122411 | Unrecognized SKU; suggested correction 12241 (unconfirmed). | No | | |
| 82 | Bay 8, row 4, bin 1 | 118991 | Unrecognized SKU; suggested correction 11899 (unconfirmed). | No | | |
| 83 | Bay 8, row 5, bin 1 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |
| 84 | Bay 8, row 5, bin 2 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |
| 85 | Bay 9, row 2, bin 1 | 120110 | Unrecognized SKU; suggested correction 12011 (unconfirmed). The same bin also lists 12011; check for a duplicate reading. | No | | |
| 86 | Bay 9, row 4, bin 1 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |
| 87 | Bay 9, row 5, bin 1 | — | Bin was not included in the December 26 audit. Count everything in it or confirm it is empty. | No | | |

## 2. Large-item location audit

Start this section after section 1. Large Items was not included in the December 26 audit.

Floor defines Large Items as a separate named bay with one row and two bins. Its current internal bay number is 9. These are separate from the numbered Bay 9 used in the December 26 audit, whose current internal number is 27.

| # | Location | Floor location code | Checked | SKUs and quantities found | Checked at |
|---:|---|---|---|---|---|
| 88 | Large Items, row 1, bin 1 | 9-1-1 | No | | |
| 89 | Large Items, row 1, bin 2 | 9-1-2 | No | | |

### Additional large items, trailers, or warehouse locations

Record any additional trailer or warehouse location checked during the live audit.

| Location or trailer | SKU | Quantity found | Checked | Result | Checked at |
|---|---|---|---|---|---|
| | | | No | | |

## 3. Review notes

Record remaining discrepancies and anything to review with Alisha after the live audit.
