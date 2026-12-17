import { isValidGtin } from "../lib/gtin.js";
import { normalizeName } from "./generateConvenienceCatalog.js";

/**
 * Published US convenience tobacco GTINs from Buycott / UPC Item DB / distributor sheets.
 * Open Food Facts does not catalog US cigarettes. Only codes that already pass
 * a GS1 check digit are kept — never rewrite the last digit.
 */
const RAW = [
  ["028200136800", "Marlboro Red Label Box King", "Marlboro", "20ct"],
  ["028200003577", "Marlboro King Box", "Marlboro", "20ct"],
  ["027200002252", "Kool Filter Box", "Kool", "20ct"],
  ["012300114134", "Camel Red 100 Box", "Camel", "20ct"],
  ["046100200018", "American Spirit Orange", "American Spirit", "20ct"],
  ["047995855093", "American Spirit Yellow", "American Spirit", "20ct"],
  ["026100005752", "Newport Menthol Box", "Newport", "20ct"],
  ["026100005721", "Newport Cigarettes", "Newport", "20ct"],
];

export function tobaccoStaplesReal() {
  return RAW.filter(([upc]) => isValidGtin(upc)).map(([upc, item_name, brand, pack_size]) => ({
    upc,
    item_name,
    brand,
    description: `${item_name} convenience tobacco staple`,
    pack_size,
    category: "Tobacco",
    source: "curated",
    weight: 22,
    name_normalized: normalizeName(item_name),
  }));
}
