/** Named invoice lines used to score matcher accuracy. No photos shipped in this repo. */

export const NATIONAL_INVOICE_LINES = [
  { item_name: "Coca-Cola Classic 20oz", expect: /coca-cola|coke/i },
  { item_name: "Pepsi 20oz", expect: /pepsi/i },
  { item_name: "Doritos Nacho Cheese", expect: /doritos/i },
  { item_name: "Snickers Bar", expect: /snickers/i },
  { item_name: "Red Bull Energy Drink 8.4oz", expect: /red bull/i },
  { item_name: "Gatorade Fruit Punch", expect: /gatorade/i },
  { item_name: "Monster Energy Original", expect: /monster/i },
  { item_name: "Lay's Classic Potato Chips", expect: /lay/i },
  { item_name: "Takis Fuego", expect: /takis/i },
  { item_name: "Oreo Cookies", expect: /oreo/i },
];

export const MEXICAN_INVOICE_LINES = [
  { item_name: "Jarritos Mango 12.5oz", expect: /jarritos/i },
  { item_name: "Modelo Especial 12pk", expect: /modelo/i },
  { item_name: "Takis Fuego 9.9oz", expect: /takis/i },
  { item_name: "Bimbo White Bread", expect: /bimbo/i },
  { item_name: "Goya Black Beans 15oz", expect: /goya/i },
  { item_name: "Jumex Mango Nectar", expect: /jumex/i },
  { item_name: "Valentina Hot Sauce", expect: /valentina/i },
  { item_name: "Tajin Clasico", expect: /tajin/i },
  { item_name: "Cafe Bustelo", expect: /bustelo/i },
  { item_name: "Topo Chico Mineral Water", expect: /topo chico/i },
  { item_name: "Barcel Chipotle peanuts", expect: /barcel/i },
  { item_name: "Gamesa Marias cookies 6.1oz", expect: /gamesa|marias/i },
  { item_name: "Clamato Original 64oz", expect: /clamato/i },
];

/** Typical c-store invoice mix used to score 95%+ category coverage. */
export const COVERAGE_INVOICE_LINES = [
  { category: "Beverages", item_name: "Coca-Cola Classic 20oz", expect: /coca-cola|coke/i },
  { category: "Beverages", item_name: "Pepsi 20oz", expect: /pepsi/i },
  { category: "Beverages", item_name: "Gatorade Fruit Punch", expect: /gatorade/i },
  { category: "Snacks", item_name: "Doritos Nacho Cheese", expect: /doritos/i },
  { category: "Snacks", item_name: "Lay's Classic Potato Chips", expect: /lay/i },
  { category: "Snacks", item_name: "Takis Fuego", expect: /takis/i },
  { category: "Candy", item_name: "Snickers Bar", expect: /snickers/i },
  { category: "Candy", item_name: "Reese's Peanut Butter Cups", expect: /reese/i },
  { category: "Candy", item_name: "Skittles Original", expect: /skittles/i },
  { category: "Candy", item_name: "M&M's Peanut", expect: /m&m|m and m/i },
  { category: "Frozen", item_name: "Haagen Dazs Ice Cream", expect: /haagen|dazs|hagen/i },
  { category: "Frozen", item_name: "Hot Pockets Pepperoni Pizza", expect: /hot pocket/i },
  { category: "Frozen", item_name: "Totino's Pizza Rolls", expect: /totino/i },
  { category: "Dairy", item_name: "Yoplait Yogurt", expect: /yoplait|yogurt|yoghurt/i },
  { category: "Dairy", item_name: "Philadelphia Cream Cheese", expect: /philadelphia|cream cheese/i },
  { category: "Alcohol", item_name: "Modelo Especial 12pk", expect: /modelo/i },
  { category: "Alcohol", item_name: "Corona Extra", expect: /corona/i },
  { category: "Tobacco", item_name: "Marlboro Red Box", expect: /marlboro/i },
  { category: "Tobacco", item_name: "Newport Menthol Box", expect: /newport/i },
  { category: "Ethnic", item_name: "Jarritos Mango 12.5oz", expect: /jarritos/i },
  { category: "Ethnic", item_name: "Goya Black Beans 15oz", expect: /goya/i },
  { category: "Ethnic", item_name: "Bimbo White Bread", expect: /bimbo/i },
  { category: "Ethnic", item_name: "Tajin Clasico", expect: /tajin/i },
  { category: "Energy", item_name: "Red Bull Energy Drink 8.4oz", expect: /red bull/i },
];

export function scoreMatches(rows) {
  const hits = rows.filter((row) => row.ok).length;
  return {
    total: rows.length,
    hits,
    accuracy: rows.length ? hits / rows.length : 0,
  };
}
