# PR 35 owner review packet | December 25, 2026

**NO-GO. This record grants no authorization.** Reviewed code dbb02e841bc1708e5e4b73cbb490c6b8869f1c41, runtime 5922fcceed1abc02dd6a3c17aa32dc25e86ac460. Times below are UTC.

## Prior scope and five independent decisions

The installed Worker has an additional local grant, tees4-five-grant.json, term until-revoked, recorded 2026-12-23T05:10:39.554Z. Its authority field attributes five unchanged templates to the owner. The five paths and digests matched the active policy. Its policy hash `336a9655aa8ef3de02b954bdc2a9345644130c16e27749521e7bb3ed6f85112f` also matched the configured policy on this check. The local standingFive exception is absent from the candidate. The table requests a decision for the candidate without revoking or transferring the installed grant. Original schema 2 reviews have expired. The Dec 14 reviews covered unchanged retail and exact supplier-name additions for 10680, 10682 and 10683. The Dec 15 renewals for 10679 and 10684 preserved approved scope and retail.

**Exclude six unmatched names.** 10679 Coral, Fuchsia, Heather Orange, Lime and Orange, and 10684 Fucshia (provider spelling). No implied aliases. The Dec 14 dashboard references and Dec 15 metadata recheck do not establish present placement.

See [host reconciliation and release gates](pr35-host-dec25.md).

Authenticated GET /api/products/ at 2026-12-25T14:00:22.612Z returned 17 products in one complete page. Each ID appeared once with library false. GET /api/products/{id}/ returned HTTP 200 for all six and agreed with the list. These endpoints expose id, title, type, library and colors only. The revision below is the canonical SHA-256 from src/production-template-evidence.ts templateCatalogDigest, not a provider revision number. All six match the previously pinned catalog. All five schema 2 supplier digests match the configured supplier-colors.json. Each color's price matched the listed retail. Counts describe available combinations before row selection.

| Template | Garment / Tultex | Retail | Colors / size combinations | Austin's independent decision |
|---|---|---:|---:|---|
| 10679 | Adult Shirt / 202 | $19.99 | 67 / 508 | Renew only the 62 existing supplier entries after current dashboard review, or hold 10679. |
| 10680 | Youth Shirt / 235 | $17.99 | 32 / 160 | Renew only the 32 existing supplier entries after current dashboard review, or hold 10680. |
| 10682 | Youth Sweatshirt / 320Y | $29.99 | 12 / 60 | Renew only the 12 existing supplier entries after current dashboard review, or hold 10682. |
| 10683 | Adult LongSleeve Shirt / 202LS | $21.99 | 20 / 160 | Renew only the 20 existing supplier entries after current dashboard review, or hold 10683. |
| 10684 | Women's Shirt / 213 | $18.99 | 20 / 140 | Renew only the 19 existing supplier entries after current dashboard review, or hold 10684. |

Austin should verify the observations below for each ID and supply independently verifiable zero live and staged publication evidence. The connected dashboard did not display publication counters in the template forms. Confirm unchanged price, catalog and supplier scope and give the review time and expiry within seven days of observation and within the standing grant. Record a separate hold for any difference. Revalidate the resulting evidence and grant digests before use. No new color translation, template substitution or placement change is included.

## Current placement evidence

December 25, 2026, 14:48–14:53 UTC. Read-only inspection of the signed-in [Mockupify products dashboard](https://mockupify.io/dashboard/products/) found matching title, type, blank description and case-sensitive tag order on all six edit forms. Each of the five schema 2 color lists was followed through its existing links under /dashboard/products/{template}/colors/{color}/edit/. All 151 visible Print area labels were transcribed in dashboard coordinates and checked against the catalog color IDs. Each has positive width and height. The two corners delimit the allowed design rectangle. They do not measure actual ink extent or physical dimensions. No controls were changed. No independent historical coordinates establish whether these rectangles moved.

The following featured previews were inspected through exact Shopify IDs recorded in completed journals. They show centered front designs on the shirts and a front design above the pocket on the hoodie. These examples of past output cannot validate every color, back placement or zero publications. Product ACTIVE status is not channel publication evidence.

| Template | SKU | Batch / design / export | Shopify product | Example |
|---|---|---|---|---|
| 10679 | 8040884887-202 | 6257 / 70534 / 20300 | 10546047451427 | [Adult Shirt](https://cdn.shopify.com/s/files/1/0769/7396/5603/files/3420021.png?v=1798203898) |
| 10680 | 6513946167-235 | 6244 / 70499 / 20285 | 10540006867235 | [Youth Shirt](https://cdn.shopify.com/s/files/1/0769/7396/5603/files/3419932.png?v=1798052750) |
| 10682 | 6865434710-320Y | 6178 / 70392 / 20223 | 10524057665827 | [Youth Sweatshirt](https://cdn.shopify.com/s/files/1/0769/7396/5603/files/3419637.png?v=1797398433) |
| 10683 | 1851303686-202LS | 6184 / 70398 / 20230 | 10525547954467 | [Adult Long Sleeve](https://cdn.shopify.com/s/files/1/0769/7396/5603/files/3419684.png?v=1797446145) |
| 10684 | 7578068523-213 | 6174 / 70382 / 20221 | 10523012464931 | [Women's Shirt](https://cdn.shopify.com/s/files/1/0769/7396/5603/files/3419609.png?v=1797349889) |

Evidence filenames are relative to the configured phase-c-isolated-discovery tree via activation policyFile and templates[].metadataEvidence. Source SHA-256 hashes cover original bytes. Each matrix row gives the full available sizes, including colors outside supplier scope. A dash means no exact mapping and must remain excluded. Do not correct spelling automatically.

## 10679 | Adult Shirt | 202

Tee / Unisex T-Shirt, $19.99 for every listed color. Schema 2 dashboard review expired.

- Prior tags `readytobuy, adult, 202, adjust, stock`, empty description. Current dashboard confirmation pending.
- Prior observation 2026-12-14T14:19:54.185Z, review 2026-12-15T13:58:08.462Z, recorded expiry 2026-12-20T14:19:54.185Z.
- Evidence `template-10679-price-renewal-1797343088462.json` SHA-256 `822ff70b23d6127d6b1aca9b42251883ba6ce43a4a2175c6a307b912b61df742`
- Prior grant metadata digest `f0c111e6fc212f3dd56dc5b7387d747f3b916681c6f2ec6235802c2f660ef6b7`
- Current and prior catalog digest `fcc16ff1939375219d14ed2fe990f52d92e9eb42b6e63f0d3ac2884f31b9bb64`
- Current and prior supplier digest `ba5b0140e0e6f8eb5b606391390590bb22d7e99a5049b61d6744791bdf4731e8`

| Color ID | Provider name | Supplier code | Sizes | Saved print area (x1,y1) to (x2,y2) |
|---:|---|---|---|---|
| 20083 | Black | 50 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (711,1103) to (1711,2097) |
| 20084 | Aqua | 04 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (716,1105) to (1722,2051) |
| 20085 | Baby Blue | 25 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (711,1106) to (1690,2052) |
| 20086 | Bright Coral | 63 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (739,1002) to (1675,2009) |
| 20087 | Brown | 55 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (703,1054) to (1683,2034) |
| 20088 | Cantaloupe | 66 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (697,1096) to (1702,2075) |
| 20089 | Cardinal | 10 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (703,1054) to (1685,2073) |
| 20090 | Carolina Blue | 02 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (692,1018) to (1706,1978) |
| 20091 | Cassis | 30 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (692,1134) to (1723,2142) |
| 20092 | Charcoal | 59 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (712,1126) to (1692,2128) |
| 20093 | Coal | 40 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (722,1094) to (1737,2073) |
| 20094 | Coral | - | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (685,1101) to (1712,2058) |
| 20095 | Deep Blue | 62 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (676,1097) to (1717,2123) |
| 20096 | Desert Brown | 52 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (692,1144) to (1705,2113) |
| 20097 | Forest Green | 56 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (704,1096) to (1695,2114) |
| 20098 | Burgundy | 70 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (694,1132) to (1702,2131) |
| 20099 | Fuchsia | - | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (680,1164) to (1727,2214) |
| 20100 | Ginger | 79 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (696,1120) to (1698,2059) |
| 20101 | Gold | 12 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (686,1120) to (1727,2100) |
| 20102 | Heather Aqua Blue | 07 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (609,1113) to (1809,2178) |
| 20103 | Heather Burgundy | 53 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (723,1158) to (1695,2120) |
| 20104 | Heather Cantaloupe | 33 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (700,1223) to (1690,2140) |
| 20105 | Heather Cardinal | 54 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (713,1171) to (1679,2164) |
| 20106 | Heather Cassis | 11 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (702,1185) to (1691,2178) |
| 20107 | Heather Charcoal | 13 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (698,1115) to (1701,2116) |
| 20108 | Heather Grey | 09 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (671,1148) to (1718,2195) |
| 20109 | Heather Indigo Blue | 57 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (688,1070) to (1747,2121) |
| 20110 | Heather Denim | 14 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (699,1083) to (1691,2083) |
| 20111 | Heather Graphite | 15 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (707,1138) to (1695,2038) |
| 20112 | Heather Kelly | 60 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (686,1143) to (1697,2103) |
| 20113 | Heather Light Sage | 47 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (594,1163) to (1819,2298) |
| 20114 | Heather Mellow Yellow | 41 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (670,1164) to (1705,2177) |
| 20115 | Heather Military Green | 06 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (715,1185) to (1694,2162) |
| 20116 | Heather Neo Mint | 19 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (675,1158) to (1732,2173) |
| 20117 | Heather Orange | - | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (670,1148) to (1737,2102) |
| 20118 | Heather Purist Blue | 05 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (676,1163) to (1715,2140) |
| 20119 | Heather Purple | 67 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (666,1147) to (1727,2216) |
| 20120 | Heather Red | 17 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (687,1149) to (1731,2131) |
| 20121 | Heather Royal | 75 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (678,1182) to (1738,2217) |
| 20122 | Heather Rust | 84 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (692,1110) to (1711,2097) |
| 20123 | Heather Turquoise | 77 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (672,1123) to (1737,2146) |
| 20124 | Indigo | 68 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (665,1120) to (1742,2091) |
| 20125 | Kelly Green | 18 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (660,1109) to (1760,2116) |
| 20126 | Light Sage | 08 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (704,1205) to (1702,2157) |
| 20127 | Light Slate | 03 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (697,1186) to (1691,2075) |
| 20128 | Lime | - | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (703,1209) to (1670,2152) |
| 20129 | Military Green | 21 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (708,1185) to (1681,2116) |
| 20130 | Mint | 22 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (739,1227) to (1675,2160) |
| 20131 | Natural | 24 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (723,1259) to (1669,2252) |
| 20132 | Navy | 65 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (693,1209) to (1713,2181) |
| 20133 | Neo Mint | 23 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (734,1249) to (1648,2204) |
| 20134 | Orange | - | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (697,1141) to (1684,2089) |
| 20135 | Peach | 28 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (718,1137) to (1673,2129) |
| 20136 | Pink | 42 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (717,1149) to (1680,2075) |
| 20137 | Purple | 31 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (739,1131) to (1663,1992) |
| 20138 | Red | 32 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (714,1138) to (1685,2072) |
| 20139 | Royal | 34 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (698,1160) to (1713,2115) |
| 20140 | Sand | 89 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (723,1126) to (1684,2060) |
| 20141 | Serenity Blue | 46 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (697,1137) to (1714,2069) |
| 20142 | Silver | 35 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (739,1179) to (1660,2119) |
| 20143 | Slate | 36 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (721,1154) to (1664,2099) |
| 20144 | Sunshine | 37 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (722,1195) to (1685,2157) |
| 20145 | Teal | 38 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (678,1097) to (1723,2076) |
| 20146 | Terracotta | 39 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (683,1156) to (1714,2098) |
| 20147 | Turquoise | 78 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (716,1168) to (1690,2057) |
| 20148 | Vintage White | 01 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (729,1203) to (1678,2168) |
| 20316 | White | 00 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large | (740,1149) to (1676,2122) |

## 10680 | Youth Shirt | 235

Youth Tee / T-Shirt, $17.99 for every listed color. Schema 2 dashboard review expired.

- Prior tags `readytobuy, youth, 235, adjust`, empty description. Current dashboard confirmation pending.
- Prior observation 2026-12-14T14:19:54.185Z, review 2026-12-15T05:23:57.658Z, recorded expiry 2026-12-20T14:19:54.185Z.
- Evidence `template-10680.json` SHA-256 `8f5e2e40b6050b9667ba6dbf5ba0b4282fade80ae154fa21c131ef44a7bca7e9`
- Prior grant metadata digest `fb6d1566d3656785c5197e21632db0e2c2084fa53fbfeca9de9d22159f52d9a2`
- Current and prior catalog digest `fcee778de2222890e5edf1019dda5699a3ad415f952350f6296a47c7d655127d`
- Current and prior supplier digest `eb3a1434f50428ad39c2a06ad95634c4201824ff20e7f1b006d32bf072037031`

| Color ID | Provider name | Supplier code | Sizes | Saved print area (x1,y1) to (x2,y2) |
|---:|---|---|---|---|
| 20149 | White | 00 | Small, Medium, Large, X-Small, X-Large | (598,845) to (1322,1529) |
| 20150 | Black | 50 | Small, Medium, Large, X-Small, X-Large | (633,739) to (1295,1439) |
| 20151 | Baby Blue | 26 | Small, Medium, Large, X-Small, X-Large | (650,865) to (1304,1458) |
| 20152 | Charcoal | 58 | Small, Medium, Large, X-Small, X-Large | (607,758) to (1313,1458) |
| 20153 | Fuchsia | 69 | Small, Medium, Large, X-Small, X-Large | (615,768) to (1339,1415) |
| 20154 | Heather Burgundy | 53 | Small, Medium, Large, X-Small, X-Large | (634,767) to (1323,1450) |
| 20155 | Heather Cantaloupe | 33 | Small, Medium, Large, X-Small, X-Large | (624,775) to (1322,1421) |
| 20156 | Heather Cassis | 30 | Small, Medium, Large, X-Small, X-Large | (623,766) to (1322,1492) |
| 20157 | Heather Charcoal | 09 | Small, Medium, Large, X-Small, X-Large | (614,776) to (1321,1500) |
| 20158 | Heather Denim | 25 | Small, Medium, Large, X-Small, X-Large | (623,784) to (1311,1487) |
| 20159 | Heather Graphite | 59 | Small, Medium, Large, X-Small, X-Large | (624,767) to (1313,1485) |
| 20160 | Heather Grey | 10 | Small, Medium, Large, X-Small, X-Large | (615,767) to (1320,1405) |
| 20161 | Heather Kelly | 17 | Small, Medium, Large, X-Small, X-Large | (606,757) to (1322,1422) |
| 20162 | Heather Mellow Yellow | 41 | Small, Medium, Large, X-Small, X-Large | (606,776) to (1304,1536) |
| 20163 | Heather Military Green | 06 | Small, Medium, Large, X-Small, X-Large | (614,767) to (1321,1537) |
| 20164 | Heather Neo Mint | 19 | Small, Medium, Large, X-Small, X-Large | (642,776) to (1314,1503) |
| 20165 | Heather Orange | 66 | Small, Medium, Large, X-Small, X-Large | (615,767) to (1312,1493) |
| 20166 | Heather Purist Blue | 05 | Small, Medium, Large, X-Small, X-Large | (614,784) to (1321,1448) |
| 20167 | Heather Purple | 67 | Small, Medium, Large, X-Small, X-Large | (598,757) to (1339,1475) |
| 20168 | Heather Red | 70 | Small, Medium, Large, X-Small, X-Large | (607,784) to (1304,1494) |
| 20169 | Heather Royal | 75 | Small, Medium, Large, X-Small, X-Large | (624,784) to (1314,1537) |
| 20170 | Indigo | 68 | Small, Medium, Large, X-Small, X-Large | (605,794) to (1330,1520) |
| 20171 | Kelly Green | 60 | Small, Medium, Large, X-Small, X-Large | (607,802) to (1430,1687) |
| 20172 | Military Green | 54 | Small, Medium, Large, X-Small, X-Large | (607,766) to (1330,1491) |
| 20173 | Natural | 24 | Small, Medium, Large, X-Small, X-Large | (624,802) to (1366,1520) |
| 20174 | Navy | 65 | Small, Medium, Large, X-Small, X-Large | (597,784) to (1339,1519) |
| 20175 | Pink | 11 | Small, Medium, Large, X-Small, X-Large | (607,748) to (1357,1476) |
| 20176 | Purple | 64 | Small, Medium, Large, X-Small, X-Large | (589,758) to (1331,1476) |
| 20177 | Red | 12 | Small, Medium, Large, X-Small, X-Large | (606,776) to (1331,1495) |
| 20178 | Royal | 13 | Small, Medium, Large, X-Small, X-Large | (598,784) to (1322,1502) |
| 20179 | Silver | 35 | Small, Medium, Large, X-Small, X-Large | (607,741) to (1349,1457) |
| 20180 | Vintage White | 01 | Small, Medium, Large, X-Small, X-Large | (598,767) to (1329,1476) |

## 10681 | Adult Sweatshirt | 320

Hoodie / Unisex Hoodie, $33.99 for every listed color. Schema 1 reference investigation only. Excluded from the five renewals.

- Prior tags `readytobuy, Adult, hoodie, 320, adjust`, empty description. Current dashboard confirmation pending.
- Prior observation 2026-12-09T20:42:18.033Z, review 2026-12-09T20:42:18.033Z, recorded expiry 2026-12-11T20:38:29.464Z.
- Evidence `hoodie-10681-template-evidence-v1.json` SHA-256 `4e5fd6661152da82a8a394f78f86e2fea77c6cef132cd1a8ebae9c6451ef51db`
- Prior grant metadata digest `81bba3441f9962ac8af4cf7119f7dd3cc1b3e962f6746148679fbad0c5c8d9ee`
- Current and prior catalog digest `0d4b4831b539a62c49fbde3d2d8930a9c07662c4b72bc803d7dd3b1511e8b1ba`
- Current mapping digest only `8508b8bdf4b74eb89b362b633f4b744a80236d0d31bf52376110463664afd98f`

| Color ID | Provider name | Supplier code | Sizes |
|---:|---|---|---|
| 20181 | White | 00 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large |
| 20182 | Black | 50 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large |
| 20183 | Brown | 56 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20184 | Cantaloupe | 66 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20185 | Charcoal | 59 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20186 | Columbia Blue | 26 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large |
| 20187 | Forest | 54 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20188 | Heather Charcoal | 09 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large |
| 20189 | Heather Denim | 25 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large |
| 20190 | Heather Graphite | 10 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large |
| 20191 | Heather Grey | 11 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large |
| 20192 | Heather Red | 70 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large |
| 20194 | Light Pink | 30 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20196 | Maroon | 53 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20197 | Military Green | 55 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20198 | Natural | 27 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20199 | Navy | 65 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large, 5X-Large |
| 20200 | Neo Mint | 17 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20202 | Purist Blue | 12 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large |
| 20203 | Purple | 67 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20204 | Red | 13 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large |
| 20205 | Royal | 75 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |
| 20206 | Sand | 24 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large |

## 10682 | Youth Sweatshirt | 320Y

Youth Hoodie / Youth Hoodie, $29.99 for every listed color. Schema 2 dashboard review expired.

- Prior tags `readytobuy, youth, hoodie, 320y, adjust`, empty description. Current dashboard confirmation pending.
- Prior observation 2026-12-14T14:19:54.185Z, review 2026-12-15T05:23:57.658Z, recorded expiry 2026-12-20T14:19:54.185Z.
- Evidence `template-10682.json` SHA-256 `e9cd14952696f240e43b597e383e580a05a0f8f849e39f479383ce6afcfe4ff4`
- Prior grant metadata digest `5440543d2dc1d48d415b4ec34c282f9d23c87b6999fa4e13396794998cf7ef41`
- Current and prior catalog digest `5f03c4d3bf7bea1823e8145fa2a189b4168dea36174809b3f8a04d6fca39010d`
- Current and prior supplier digest `bd52ace75e5aa7441ab209b18048d33c9852b7bcc216a116ad7d84eb2528f801`

| Color ID | Provider name | Supplier code | Sizes | Saved print area (x1,y1) to (x2,y2) |
|---:|---|---|---|---|
| 20207 | White | 00 | Small, Medium, Large, X-Small, X-Large | (589,678) to (1322,1447) |
| 20208 | Black | 50 | Small, Medium, Large, X-Small, X-Large | (607,705) to (1322,1447) |
| 20209 | Charcoal | 58 | Small, Medium, Large, X-Small, X-Large | (598,678) to (1331,1411) |
| 20210 | Heather Charcoal | 10 | Small, Medium, Large, X-Small, X-Large | (607,661) to (1375,1412) |
| 20211 | Heather Denim | 66 | Small, Medium, Large, X-Small, X-Large | (598,704) to (1357,1402) |
| 20212 | Heather Graphite | 59 | Small, Medium, Large, X-Small, X-Large | (572,687) to (1348,1411) |
| 20213 | Heather Grey | 09 | Small, Medium, Large, X-Small, X-Large | (598,652) to (1304,1421) |
| 20214 | Heather Red | 71 | Small, Medium, Large, X-Small, X-Large | (634,687) to (1349,1403) |
| 20215 | Light Pink | 30 | Small, Medium, Large, X-Small, X-Large | (607,695) to (1357,1430) |
| 20216 | Navy | 65 | Small, Medium, Large, X-Small, X-Large | (581,652) to (1367,1359) |
| 20217 | Red | 70 | Small, Medium, Large, X-Small, X-Large | (589,705) to (1375,1430) |
| 20218 | Royal | 75 | Small, Medium, Large, X-Small, X-Large | (588,704) to (1375,1439) |

## 10683 | Adult LongSleeve Shirt | 202LS

Long Sleeve Tee / Unisex Long Sleeve T-Shirt, $21.99 for every listed color. Schema 2 dashboard review expired.

- Prior tags `readytobuy, adult, longsleeve, 202ls, adjust`, empty description. Current dashboard confirmation pending.
- Prior observation 2026-12-14T14:19:54.185Z, review 2026-12-15T05:23:57.658Z, recorded expiry 2026-12-20T14:19:54.185Z.
- Evidence `template-10683.json` SHA-256 `f7478572812c355f406a37dacebf341285365ffc04b3b0e63e069ec2e8c37e44`
- Prior grant metadata digest `8c36584860e3721cda1603945699a52e578c98bb3c1a1740559077e9f99ecb18`
- Current and prior catalog digest `609bb1c610f37ae1c7b13b57cbddafd340c7ceb0bba5df21d822ecc577afff34`
- Current and prior supplier digest `6d055ee531a2d179bb88aba6a31696b90550686ce80390bbdc60d25ff8b80169`

| Color ID | Provider name | Supplier code | Sizes | Saved print area (x1,y1) to (x2,y2) |
|---:|---|---|---|---|
| 20219 | White | 00 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (599,749) to (1322,1381) |
| 20220 | Black | 50 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (616,695) to (1331,1414) |
| 20221 | Baby Blue | 25 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (598,704) to (1332,1390) |
| 20222 | Burgundy | 53 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (616,696) to (1322,1353) |
| 20223 | Charcoal | 59 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (608,686) to (1313,1319) |
| 20224 | Heather Charcoal | 13 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (642,774) to (1321,1414) |
| 20225 | Heather Denim | 14 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (607,740) to (1305,1424) |
| 20226 | Heather Graphite | 15 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (607,714) to (1312,1363) |
| 20227 | Heather Grey | 09 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (599,758) to (1331,1399) |
| 20228 | Heather Kelly | 90 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (590,748) to (1348,1373) |
| 20229 | Heather Military Green | 55 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (616,801) to (1295,1442) |
| 20230 | Heather Red | 71 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (599,714) to (1322,1415) |
| 20232 | Kelly Green | 91 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (633,765) to (1312,1466) |
| 20233 | Military Green | 21 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (625,731) to (1295,1397) |
| 20234 | Natural | 24 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (632,793) to (1320,1458) |
| 20235 | Navy | 65 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (625,784) to (1287,1476) |
| 20236 | Red | 32 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (625,739) to (1321,1545) |
| 20237 | Royal | 34 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (617,836) to (1313,1502) |
| 20238 | Sand | 10 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (617,749) to (1330,1441) |
| 20239 | Vintage White | 01 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large, 4X-Large | (599,748) to (1366,1406) |

## 10684 | Women's Shirt | 213

Women's Tee / Women's T-Shirt, $18.99 for every listed color. Schema 2 dashboard review expired.

- Prior tags `Adult, Readytobuy, Womens, 213, adjust`, empty description. Current dashboard confirmation pending.
- Prior observation 2026-12-14T14:19:54.185Z, review 2026-12-15T13:58:08.462Z, recorded expiry 2026-12-20T14:19:54.185Z.
- Evidence `template-10684-price-renewal-1797343088462.json` SHA-256 `5cf1b9086fefc27a79cfa7d79e29c9ada7f1534790ee57d6bf7050acdccb7048`
- Prior grant metadata digest `731e838996a9902ba2184478584247719bd15ddfe8bd9e2c3d0ded5261250286`
- Current and prior catalog digest `49c05b830474a09c85855233dd5a310a7bc76440451f0fbc1862646f797a7ee5`
- Current and prior supplier digest `1d0d31d932068c3e31c15280bce3e5b6c92ac9f3cc9f82afae6416fc599c8f31`

| Color ID | Provider name | Supplier code | Sizes | Saved print area (x1,y1) to (x2,y2) |
|---:|---|---|---|---|
| 20240 | White | 00 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (692,784) to (1273,1408) |
| 20241 | Black | 50 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (679,803) to (1260,1324) |
| 20242 | Aqua | 04 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (667,860) to (1272,1436) |
| 20243 | Baby Blue | 25 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (674,815) to (1287,1390) |
| 20244 | Brown | 60 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (676,768) to (1281,1401) |
| 20245 | Charcoal | 59 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (665,766) to (1287,1381) |
| 20246 | Coal | 09 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (674,801) to (1261,1401) |
| 20247 | Coral | 27 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (674,735) to (1296,1336) |
| 20248 | Fucshia | - | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (694,800) to (1286,1369) |
| 20249 | Heather Grey | 10 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (691,763) to (1273,1383) |
| 20250 | Indigo | 68 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (662,819) to (1267,1404) |
| 20251 | Kelly Green | 11 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (671,798) to (1283,1347) |
| 20252 | Military Green | 54 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (690,773) to (1287,1350) |
| 20253 | Natural | 24 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (686,737) to (1277,1297) |
| 20254 | Navy | 65 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (677,782) to (1281,1399) |
| 20255 | Pink | 12 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (691,811) to (1271,1343) |
| 20256 | Purple | 67 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (683,808) to (1273,1398) |
| 20257 | Red | 70 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (674,791) to (1270,1439) |
| 20258 | Royal | 75 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (671,737) to (1280,1308) |
| 20259 | Teal | 14 | Small, Medium, Large, X-Small, X-Large, 2X-Large, 3X-Large | (670,775) to (1267,1353) |

## Why 10681 cannot be replaced from current evidence

The live catalog still matches the pinned Hoodie. Catalog identity alone cannot verify an export. On December 25 authenticated GET /api/exports/ completed both pages, 953 entries and zero active at observation. Intersection with all 12 locally acknowledged template 10681 exports with Shopify handoffs was empty. The export IDs checked were 20216, 20220, 20260, 20261, 20262, 20263, 20264, 20265, 20266, 20268, 20269 and 20270. Batch 6240 remains uncertain and excluded.

| Export | Product SKU | Batch | Design | Shopify product | Journal export reads | Current GET |
|---|---|---:|---:|---:|---:|---|
| 20216 | 7216454957-320 | 6156 | 70333 | 10504471642403 | 3 | HTTP 404 |
| 20270 | 6133985840-320 | 6239 | 70492 | 10537290891555 | 1 | HTTP 404 |

Neither has a cleanup event, matching local retention archive directory or matching exportId entry found in export-retention/cleanup.jsonl. Installed retention.mjs checks active policy references before cleanup. A 404 establishes current unavailability to this account. Deletion, retention expiry or access changes cannot be distinguished from the available evidence.

**Decision for Austin.** Identify a retrievable, independently verified 10681 export for this same shop with its original SKU, batch, design, Shopify GID and matching local settled handoff, or keep 10681 held. No such replacement is available in the checked set. If none exists, a change of scope requires separate owner authorization and safety review before implementation. No new export is implied. The six-template policy in src/production-template-readiness.ts prevents simply dropping the rule. src/production-template-evidence.ts verifyTemplateReference requires a live matching export, upload request, verified assignment and original Shopify reconciliation snapshot with matching projection, digest and no publications. Schema 2 explicitly excludes 10681. Archived duplicate evidence cannot replace that proof.

The December 25 follow-up checked the full installed Worker and companion Artwork Worker journal populations for 10681. Worker held the twelve acknowledged records above plus only the uncertain 6240 claim. Artwork Worker held none. Shopify still returns both 10504471642403 and 10537290891555 as ACTIVE Unisex Hoodie products. Neither Shopify product status nor matching dashboard metadata supplies the missing Mockupify evidence.
