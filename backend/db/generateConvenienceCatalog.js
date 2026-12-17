const FLAVORS = [
  "Original", "Classic", "Cherry", "Vanilla", "Lemon", "Lime", "Orange", "Grape",
  "Peach", "Mango", "Berry", "Watermelon", "Apple", "Cola", "Zero", "Diet",
  "Spicy", "BBQ", "Ranch", "Cheese", "Salted", "Honey", "Mint", "Coffee", "Strawberry",
];

const PACKS = ["6pk", "8pk", "10pk", "12pk", "24pk", "8oz", "12oz", "16oz", "20oz", "1L"];

const BRANDS = [
  ["Coca-Cola", "Beverages"], ["Diet Coke", "Beverages"], ["Sprite", "Beverages"], ["Fanta", "Beverages"],
  ["Pepsi", "Beverages"], ["Mountain Dew", "Beverages"], ["Dr Pepper", "Beverages"], ["7UP", "Beverages"],
  ["Gatorade", "Beverages"], ["Powerade", "Beverages"], ["Dasani", "Beverages"], ["Aquafina", "Beverages"],
  ["LIFEWTR", "Beverages"], ["Arizona", "Beverages"], ["BodyArmor", "Beverages"], ["Vitaminwater", "Beverages"],
  ["Jarritos", "Beverages"], ["Jumex", "Beverages"], ["Clamato", "Beverages"], ["Sangria Senorial", "Beverages"],
  ["Mexican Coke", "Beverages"], ["Sidral Mundet", "Beverages"], ["Coco Rico", "Beverages"], ["Inca Kola", "Beverages"],
  ["Red Bull", "Energy"], ["Monster", "Energy"], ["Celsius", "Energy"], ["Bang", "Energy"],
  ["Alani Nu", "Energy"], ["5-Hour Energy", "Energy"], ["Prime Hydration", "Energy"], ["Ghost Energy", "Energy"],
  ["Olipop", "Beverages"], ["Poppi", "Beverages"], ["C4 Energy", "Energy"], ["Reign", "Energy"],
  ["Lay's", "Snacks"], ["Doritos", "Snacks"], ["Cheetos", "Snacks"], ["Fritos", "Snacks"],
  ["Ruffles", "Snacks"], ["Tostitos", "Snacks"], ["SunChips", "Snacks"], ["Takis", "Snacks"],
  ["Barcel", "Snacks"], ["Sabritas", "Snacks"], ["Ruffles Queso", "Snacks"], ["Churrumais", "Snacks"],
  ["Oreo", "Snacks"], ["Ritz", "Snacks"], ["Chips Ahoy", "Snacks"], ["Planters", "Snacks"],
  ["Jack Link's", "Snacks"], ["Slim Jim", "Snacks"], ["Combos", "Snacks"], ["Hostess", "Snacks"],
  ["Nature Valley", "Snacks"], ["Quaker", "Snacks"], ["Nutty Bars", "Snacks"], ["Little Debbie", "Snacks"],
  ["Snickers", "Candy"], ["Milky Way", "Candy"], ["Twix", "Candy"], ["M&M's", "Candy"],
  ["Reese's", "Candy"], ["Hershey's", "Candy"], ["Kit Kat", "Candy"], ["Skittles", "Candy"],
  ["Starburst", "Candy"], ["Extra Gum", "Candy"], ["Trident", "Candy"], ["Twizzlers", "Candy"],
  ["Marlboro", "Tobacco"], ["Newport", "Tobacco"], ["Camel", "Tobacco"], ["Copenhagen", "Tobacco"],
  ["Grizzly", "Tobacco"], ["Skoal", "Tobacco"], ["Swisher", "Tobacco"], ["White Owl", "Tobacco"],
  ["Bud Light", "Alcohol"], ["Budweiser", "Alcohol"], ["Michelob Ultra", "Alcohol"], ["Miller Lite", "Alcohol"],
  ["Coors Light", "Alcohol"], ["Modelo", "Alcohol"], ["Corona", "Alcohol"], ["Pacifico", "Alcohol"],
  ["White Claw", "Alcohol"], ["Truly", "Alcohol"], ["Dos Equis", "Alcohol"], ["Tecate", "Alcohol"],
  ["Hot Pockets", "Frozen"], ["Totino's", "Frozen"], ["DiGiorno", "Frozen"], ["El Monterey", "Frozen"],
  ["Maruchan", "Grocery"], ["Nissin", "Grocery"], ["Easy Mac", "Grocery"], ["Chef Boyardee", "Grocery"],
  ["Goya", "Grocery"], ["La Costena", "Grocery"], ["Herdez", "Grocery"], ["Valentina", "Grocery"],
  ["Bimbo", "Bakery"], ["Wonder", "Bakery"], ["Sara Lee", "Bakery"], ["Thomas", "Bakery"],
  ["Philadelphia", "Dairy"], ["Great Value Milk", "Dairy"], ["Coffee Mate", "Grocery"], ["Oscar Mayer", "Grocery"],
  ["Sadaf", "Grocery"], ["Cortas", "Grocery"], ["Ziyad", "Grocery"], ["Al Wadi", "Grocery"],
  ["Cafe Bustelo", "Grocery"], ["Cafe Du Monde", "Grocery"], ["Nescafe", "Grocery"], ["Folgers", "Grocery"],
  ["Chamoy", "Grocery"], ["Tajin", "Grocery"], ["Tapatio", "Grocery"], ["Cholula", "Grocery"],
  ["Fanta Pineapple", "Beverages"], ["Squirt", "Beverages"], ["Manzanita Sol", "Beverages"], ["Crush", "Beverages"],
  ["Canada Dry", "Beverages"], ["Schweppes", "Beverages"], ["Perrier", "Beverages"], ["Topo Chico", "Beverages"],
  ["Smartwater", "Beverages"], ["Evian", "Beverages"], ["Fiji", "Beverages"], ["Hint Water", "Beverages"],
  ["Capri Sun", "Beverages"], ["Minute Maid", "Beverages"], ["Simply Orange", "Beverages"], ["Tropicana", "Beverages"],
  ["Sunny D", "Beverages"], ["V8", "Beverages"], ["Ocean Spray", "Beverages"], ["Snapple", "Beverages"],
  ["Brisk", "Beverages"], ["Gold Peak", "Beverages"], ["Pure Leaf", "Beverages"], ["Lipton", "Beverages"],
  ["Peace Tea", "Beverages"], ["Mistic", "Beverages"], ["Calypso", "Beverages"], ["Koala", "Beverages"],
  ["Cheez-It", "Snacks"], ["Goldfish", "Snacks"], ["Pringles", "Snacks"], ["Kettle Brand", "Snacks"],
  ["Cape Cod", "Snacks"], ["Popchips", "Snacks"], ["Pirate's Booty", "Snacks"], ["SkinnyPop", "Snacks"],
  ["Quest", "Snacks"], ["RXBAR", "Snacks"], ["Clif Bar", "Snacks"], ["Kind", "Snacks"],
  ["Rice Krispies Treats", "Snacks"], ["Nutella", "Snacks"], ["Uncrustables", "Frozen"], ["Totino Pizza", "Frozen"],
  ["Ben & Jerry's", "Frozen"], ["Haagen-Dazs", "Frozen"], ["Klondike", "Frozen"], ["Drumstick", "Frozen"],
  ["Eggo", "Frozen"], ["Jimmy Dean", "Frozen"], ["State Fair", "Frozen"], ["Corn Dog", "Frozen"],
  ["Bar-S", "Grocery"], ["Spam", "Grocery"], ["Hormel", "Grocery"], ["Bush's", "Grocery"],
  ["Old El Paso", "Grocery"], ["Pace", "Grocery"], ["Rotel", "Grocery"], ["Ro-Tel", "Grocery"],
  ["Jif", "Grocery"], ["Skippy", "Grocery"], ["Smucker's", "Grocery"], ["Welch's", "Grocery"],
  ["Heinz", "Grocery"], ["Hunt's", "Grocery"], ["Del Monte", "Grocery"], ["Green Giant", "Grocery"],
  ["Yoplait", "Dairy"], ["Chobani", "Dairy"], ["Fairlife", "Dairy"], ["Horizon", "Dairy"],
  ["Sargento", "Dairy"], ["Kraft Singles", "Dairy"], ["Tillamook", "Dairy"], ["Daisy", "Dairy"],
  ["Bimbo Mantecadas", "Bakery"], ["Marinela", "Bakery"], ["Tia Rosa", "Bakery"], ["Wonderbol", "Bakery"],
  ["Entenmann's", "Bakery"], ["Drake's", "Bakery"], ["Tastykake", "Bakery"], ["Mrs Freshley's", "Bakery"],
  ["Swedish Fish", "Candy"], ["Sour Patch", "Candy"], ["Haribo", "Candy"], ["Nerds", "Candy"],
  ["Hot Tamales", "Candy"], ["Mike and Ike", "Candy"], ["Jolly Rancher", "Candy"], ["Life Savers", "Candy"],
  ["Tic Tac", "Candy"], ["Altoids", "Candy"], ["Mentos", "Candy"], ["Ice Breakers", "Candy"],
  ["Pall Mall", "Tobacco"], ["American Spirit", "Tobacco"], ["Black & Mild", "Tobacco"], ["Dutch Masters", "Tobacco"],
  ["Game Cigarillo", "Tobacco"], ["Backwoods", "Tobacco"], ["Zig Zag", "Tobacco"], ["RAW Papers", "Tobacco"],
  ["Michelob", "Alcohol"], ["Natural Light", "Alcohol"], ["Keystone", "Alcohol"], ["Pabst", "Alcohol"],
  ["Heineken", "Alcohol"], ["Stella Artois", "Alcohol"], ["Guinness", "Alcohol"], ["Blue Moon", "Alcohol"],
  ["Twisted Tea", "Alcohol"], ["Mike's Hard", "Alcohol"], ["Smirnoff Ice", "Alcohol"], ["High Noon", "Alcohol"],
  ["Vizzy", "Alcohol"], ["Cutwater", "Alcohol"], ["Topo Chico Hard", "Alcohol"], ["Bud Light Seltzer", "Alcohol"],
  ["Nesquik", "Grocery"], ["Carnation", "Grocery"], ["Ovaltine", "Grocery"], ["Swiss Miss", "Grocery"],
  ["Cup Noodles", "Grocery"], ["Sapporo Ichiban", "Grocery"], ["Indomie", "Grocery"], ["Shin Ramen", "Grocery"],
  ["La Costeña Salsa", "Grocery"], ["Embasa", "Grocery"], ["Juanita's", "Grocery"], ["El Pato", "Grocery"],
  ["Mazola", "Grocery"], ["Crisco", "Grocery"], ["Wesson", "Grocery"], ["Pam", "Grocery"],
  ["Bounty", "Grocery"], ["Charmin", "Grocery"], ["Scott", "Grocery"], ["Kleenex", "Grocery"],
  ["Tide", "Grocery"], ["Gain", "Grocery"], ["Arm & Hammer", "Grocery"], ["Downy", "Grocery"],
  ["Gillette", "Grocery"], ["Dove", "Grocery"], ["Degree", "Grocery"], ["Secret", "Grocery"],
  ["Advil", "Grocery"], ["Tylenol", "Grocery"], ["Aleve", "Grocery"], ["Pepto", "Grocery"],
  ["5 Gum", "Candy"], ["Orbit", "Candy"], ["Dentyne", "Candy"], ["Hubba Bubba", "Candy"],
  ["PayDay", "Candy"], ["Butterfinger", "Candy"], ["Baby Ruth", "Candy"], ["Almond Joy", "Candy"],
  ["York", "Candy"], ["Heath", "Candy"], ["Rolo", "Candy"], ["Crunch", "Candy"],
  ["Chester's", "Snacks"], ["Funyuns", "Snacks"], ["Munchies", "Snacks"], ["Sunchips French Onion", "Snacks"],
  ["Gardetto's", "Snacks"], ["Chex Mix", "Snacks"], ["Bugles", "Snacks"], ["CornNuts", "Snacks"],
  ["Act II", "Snacks"], ["Orville", "Snacks"], ["Smartfood", "Snacks"], ["Pop Secret", "Snacks"],
  ["Vlasic", "Grocery"], ["Claussen", "Grocery"], ["Mt Olive", "Grocery"], ["Bick's", "Grocery"],
];

function checkDigit(body) {
  let sum = 0;
  for (let i = 0; i < body.length; i += 1) {
    const n = Number(body[i]);
    sum += i % 2 === 0 ? n * 3 : n;
  }
  return String((10 - (sum % 10)) % 10);
}

export function makeCatalogUpc(brandIndex, flavorIndex, packIndex) {
  const body = `8${String(brandIndex).padStart(3, "0")}${String(flavorIndex).padStart(2, "0")}${String(packIndex).padStart(2, "0")}00`;
  return `${body}${checkDigit(body)}`;
}

export function normalizeName(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export const TARGET_CATALOG_SIZE = 50_000;

const STAPLES = [
  ["Jarritos", "Jarritos Mango 12.5oz", "12.5oz", "Beverages"],
  ["Jarritos", "Jarritos Mandarin 12.5oz", "12.5oz", "Beverages"],
  ["Modelo", "Modelo Especial 12pk", "12pk", "Alcohol"],
  ["Modelo", "Modelo Especial 24oz", "24oz", "Alcohol"],
  ["Takis", "Takis Fuego 9.9oz", "9.9oz", "Snacks"],
  ["Bimbo", "Bimbo White Bread", "20oz", "Bakery"],
  ["Bimbo", "Bimbo Large White Bread", "24oz", "Bakery"],
  ["Goya", "Goya Black Beans 15oz", "15oz", "Grocery"],
  ["Goya", "Goya Pinto Beans 15.5oz", "15.5oz", "Grocery"],
  ["Prime Hydration", "Prime Hydration Blue Raspberry", "16.9oz", "Energy"],
  ["Mexican Coke", "Mexican Coca-Cola 12oz", "12oz", "Beverages"],
  ["Jumex", "Jumex Mango Nectar 11.3oz", "11.3oz", "Beverages"],
  ["Barcel", "Barcel Takis Fuego 4oz", "4oz", "Snacks"],
  ["Sabritas", "Sabritas Churrumais 4.5oz", "4.5oz", "Snacks"],
  ["La Costena", "La Costena Chipotles 7oz", "7oz", "Grocery"],
  ["Herdez", "Herdez Salsa Verde 16oz", "16oz", "Grocery"],
  ["Valentina", "Valentina Hot Sauce 12.5oz", "12.5oz", "Grocery"],
  ["Tajin", "Tajin Clasico 5oz", "5oz", "Grocery"],
  ["Marinela", "Marinela Gansito 1.76oz", "1.76oz", "Bakery"],
  ["Cafe Bustelo", "Cafe Bustelo Espresso 10oz", "10oz", "Grocery"],
  ["Sadaf", "Sadaf Tahini 16oz", "16oz", "Grocery"],
  ["Ziyad", "Ziyad Grape Leaves 16oz", "16oz", "Grocery"],
  ["Cortas", "Cortas Hummus 13.4oz", "13.4oz", "Grocery"],
  ["Corona", "Corona Extra 12pk", "12pk", "Alcohol"],
  ["Topo Chico", "Topo Chico Mineral Water 12oz", "12oz", "Beverages"],
  ["On the Border", "On the Border Queso Jalapeno 15.25oz", "15.25oz", "Grocery"],
];

export function makeStapleUpc(index) {
  const body = `7${String(index).padStart(10, "0")}`;
  return `${body}${checkDigit(body)}`;
}

export function generateStaples() {
  return STAPLES.map(([brand, item_name, pack_size, category], index) => ({
    upc: makeStapleUpc(index),
    item_name,
    brand,
    description: `${item_name} convenience staple`,
    pack_size,
    category,
    source: "go_upc_catalog",
    weight: 22,
    name_normalized: normalizeName(item_name),
    supplier: null,
  }));
}

export function generateConvenienceCatalog(limit = TARGET_CATALOG_SIZE) {
  const products = generateStaples();
  for (let b = 0; b < BRANDS.length && products.length < limit; b += 1) {
    const [brand, category] = BRANDS[b];
    for (let f = 0; f < FLAVORS.length && products.length < limit; f += 1) {
      for (let p = 0; p < PACKS.length && products.length < limit; p += 1) {
        const flavor = FLAVORS[f];
        const pack = PACKS[p];
        const item_name = `${brand} ${flavor} ${pack}`;
        products.push({
          upc: makeCatalogUpc(b, f, p),
          item_name,
          brand,
          description: `${brand} ${flavor} convenience pack ${pack}`,
          pack_size: pack,
          category,
          source: "go_upc_catalog",
          weight: 8,
          name_normalized: normalizeName(item_name),
          supplier: null,
        });
      }
    }
  }
  return products;
}

export { BRANDS, FLAVORS, PACKS };
