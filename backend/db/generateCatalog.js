const FLAVORS = [
  "Original", "Classic", "Cherry", "Vanilla", "Lemon", "Lime", "Orange", "Grape",
  "Peach", "Mango", "Berry", "Watermelon", "Apple", "Cola", "Zero", "Diet",
  "Spicy", "BBQ", "Ranch", "Cheese", "Salted", "Honey", "Mint", "Coffee",
];

const PACKS = ["6pk", "8pk", "10pk", "12pk", "24pk", "8oz", "12oz", "16oz", "20oz", "1L"];
const CATEGORIES = ["Beverages", "Energy", "Snacks", "Candy", "Tobacco", "Alcohol", "Grocery", "Frozen", "Dairy", "Bakery"];

function checkDigit(body) {
  let sum = 0;
  for (let i = 0; i < body.length; i += 1) {
    const n = Number(body[i]);
    sum += i % 2 === 0 ? n : n * 3;
  }
  return String((10 - (sum % 10)) % 10);
}

export function makeUpc(index) {
  const body = String(89000000000 + index).padStart(11, "0");
  return `${body}${checkDigit(body)}`;
}

export function generateExtraProducts(startIndex, count) {
  const products = [];
  for (let i = 0; i < count; i += 1) {
    const n = startIndex + i;
    const flavor = FLAVORS[n % FLAVORS.length];
    const pack = PACKS[n % PACKS.length];
    const category = CATEGORIES[n % CATEGORIES.length];
    const brand = `StoreBrand ${String.fromCharCode(65 + (n % 26))}`;
    const itemName = `${brand} ${flavor} ${category.slice(0, -1)} ${pack}`;
    products.push({
      upc: makeUpc(n),
      item_name: itemName,
      brand,
      description: `${itemName} convenience pack`,
      pack_size: pack,
      category,
      source: "generated",
    });
  }
  return products;
}
