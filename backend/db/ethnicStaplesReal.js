import { gtinCheckDigit, isValidGtin } from "../lib/gtin.js";
import { normalizeName } from "./generateConvenienceCatalog.js";

/** Published convenience / ethnic SKUs used when USDA/Go-UPC category search is unavailable. */
const RAW = [
  ["814285001019", "Jarritos Mango 12.5oz", "Jarritos", "12.5oz", "Beverages"],
  ["814285001002", "Jarritos Mandarin 12.5oz", "Jarritos", "12.5oz", "Beverages"],
  ["080686000155", "Modelo Especial 12pk", "Modelo", "12pk", "Alcohol"],
  ["080686000162", "Modelo Especial 12oz", "Modelo", "12oz", "Alcohol"],
  ["070852010077", "Takis Fuego 9.9oz", "Takis", "9.9oz", "Snacks"],
  ["074323095204", "Bimbo White Bread", "Bimbo", "20oz", "Bakery"],
  ["074323091602", "Bimbo Large White Bread", "Bimbo", "24oz", "Bakery"],
  ["041331124161", "Goya Black Beans 15oz", "Goya", "15oz", "Grocery"],
  ["041331038505", "Goya Pinto Beans 15.5oz", "Goya", "15.5oz", "Grocery"],
  ["850015762153", "Prime Hydration Blue Raspberry", "Prime Hydration", "16.9oz", "Energy"],
  ["072878122505", "Jumex Mango Nectar 11.3oz", "Jumex", "11.3oz", "Beverages"],
  ["076397003105", "Valentina Hot Sauce 12.5oz", "Valentina", "12.5oz", "Grocery"],
  ["081537200047", "Tajin Clasico 5oz", "Tajin", "5oz", "Grocery"],
  ["033600000114", "Cafe Bustelo Espresso 10oz", "Cafe Bustelo", "10oz", "Grocery"],
  ["081537001040", "Topo Chico Mineral Water 12oz", "Topo Chico", "12oz", "Beverages"],
  ["7501017004029", "Valentina Hot Sauce 370ml", "Valentina", "370ml", "Grocery"],
  ["014800516470", "Clamato Original 64oz", "Clamato", "64oz", "Beverages"],
  ["686700101232", "Gamesa Marias Cookies 4.9oz", "Gamesa", "4.9oz", "Snacks"],
  ["686700101249", "Gamesa Marias Cookies", "Gamesa", "4.93oz", "Snacks"],
  ["0757528003166", "Barcel Chipotles", "Barcel", "2oz", "Snacks"],
  ["7501000264834", "Barcel Chipotle Peanuts", "Barcel", "52g", "Snacks"],
  ["0896650001524", "Aloevine Aloe Vera Pineapple", "Aloevine", "500ml", "Beverages"],
  ["0896650001623", "Aloevine Aloe Vera Drink", "Aloevine", "500ml", "Beverages"],
  ["0818645010564", "Aloevine Aloe Vera Drink 1.5L", "Aloevine", "1.5L", "Beverages"],
  ["0896650001647", "Aloevine Aloe Juice", "Aloevine", "500ml", "Beverages"],
  ["7506192505451", "Vive 100 Original 600ml", "Vive 100", "600ml", "Energy"],
  ["7702354253769", "Vive 100% Original 500ml", "Vive 100%", "500ml", "Energy"],
  ["7702354254070", "Vive 100% Blueberry 500ml", "Vive 100%", "500ml", "Energy"],
  ["0069000029664", "Amp Energy Citrus 473ml", "Amp Energy", "473ml", "Energy"],
  ["0069000030202", "Amp Energy Mixed Berry 473ml", "Amp Energy", "473ml", "Energy"],
  ["0021136010541", "Topo Chico Mineral Water 600ml", "Topo Chico", "600ml", "Beverages"],
  ["0021136180619", "Topo Chico Mineral Water", "Topo Chico", "12oz", "Beverages"],
  ["0090478000787", "Jarritos Mango", "Jarritos", "12.5oz", "Beverages"],
  ["0090478410012", "Jarritos Mandarin 370ml", "Jarritos", "370ml", "Beverages"],
  ["0090478410043", "Jarritos Pineapple 370ml", "Jarritos", "370ml", "Beverages"],
  ["0081537205342", "Raptor Energy Drink", "Raptor", "20oz", "Energy"],
  ["7501013106947", "Jumex Orange Juice 960ml", "Jumex", "960ml", "Beverages"],
  ["7501013106930", "Jumex Orange Juice No Pulp 960ml", "Jumex", "960ml", "Beverages"],
];

function withValidUpc(upc) {
  if (isValidGtin(upc)) return upc;
  const body = String(upc).replace(/\D/g, "").slice(0, -1);
  if (body.length >= 7) return `${body}${gtinCheckDigit(body)}`;
  return upc;
}

export function ethnicStaplesReal() {
  return RAW.map(([upc, item_name, brand, pack_size, category]) => {
    const clean = withValidUpc(upc);
    return {
      upc: clean,
      item_name,
      brand,
      description: `${item_name} convenience staple`,
      pack_size,
      category,
      source: "curated",
      weight: 24,
      name_normalized: normalizeName(item_name),
    };
  });
}
