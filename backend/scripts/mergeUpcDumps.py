#!/usr/bin/env python3
"""Stream free UPC dumps into a deduped CSV for upc_database."""
from __future__ import annotations

import csv
import gzip
import io
import json
import os
import re
import sys
import zipfile
from collections import Counter

csv.field_size_limit(min(sys.maxsize, 2**31 - 1))

DUMP_DIR = os.environ.get("UPC_DUMP_DIR", "/tmp/upc-dumps")
OUT_CSV = os.environ.get("UPC_MERGE_CSV", os.path.join(DUMP_DIR, "merged_upcs.csv"))
STATS_PATH = os.environ.get("UPC_MERGE_STATS", os.path.join(DUMP_DIR, "merge_stats.json"))

CATEGORY_RULES = [
    ("Tobacco", re.compile(r"tobacco|cigar|cigarette|nicotine|heatstick", re.I)),
    ("Alcohol", re.compile(r"(?<!root )(?<!ginger )(\bbeer\b|seltzer|alcohol|wine|spirit|\bmalt\b|tequila|vodka)", re.I)),
    ("Energy", re.compile(r"energy drink|energy-drink|\bmonster\b|\bred bull\b|\bcelsius\b|\bbang energy\b", re.I)),
    ("Candy", re.compile(r"candy|candies|chocolate bar|confection|gummy|gummies|skittle|snicker|bonbon|chewing gum", re.I)),
    ("Frozen", re.compile(r"ice cream|ice-cream|frozen pizza|frozen dessert|pizza roll|hot pocket|\bfrozen\b", re.I)),
    ("Dairy", re.compile(r"yogurt|yoghurt|cream cheese|cottage cheese|\bcheeses\b|\bmilks\b|\bmilk\b", re.I)),
    ("Beverages", re.compile(r"soda|soft drink|beverage|water|juice|tea|coffee|nectar|drink", re.I)),
    ("Snacks", re.compile(r"chip|crisp|snack|pretzel|popcorn|cookie|biscuit|\bnuts\b|takis", re.I)),
    ("Bakery", re.compile(r"bread|bakery|pastry|bimbo|marinela", re.I)),
]


def digits_only(value: str) -> str:
    return re.sub(r"\D", "", str(value or ""))


def gtin_check_digit(body: str) -> str:
    digits = digits_only(body)
    full_len = len(digits) + 1
    total = 0
    for i, ch in enumerate(digits):
        n = int(ch)
        pos = i + 1
        if full_len in (8, 12):
            total += n * (3 if pos % 2 == 1 else 1)
        else:
            total += n * (3 if pos % 2 == 0 else 1)
    return str((10 - (total % 10)) % 10)


def is_valid_gtin(value: str) -> bool:
    digits = digits_only(value)
    if len(digits) not in (8, 12, 13, 14):
        return False
    return digits[-1] == gtin_check_digit(digits[:-1])


def normalize_gtin(value: str) -> str:
    digits = digits_only(value)
    if len(digits) == 14 and digits.startswith("00") and is_valid_gtin(digits[2:]):
        digits = digits[2:]
    elif len(digits) == 14 and digits.startswith("0") and is_valid_gtin(digits[1:]):
        digits = digits[1:]
    if len(digits) == 11 and is_valid_gtin("0" + digits):
        digits = "0" + digits
    if len(digits) == 12 and not is_valid_gtin(digits) and is_valid_gtin("0" + digits):
        digits = "0" + digits
    if len(digits) == 13 and digits.startswith("0") and is_valid_gtin(digits[1:]):
        return digits[1:]
    return digits


def normalize_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(name or "").lower()).strip()


def classify(text: str, fallback: str = "Grocery") -> str:
    blob = text or ""
    for category, pattern in CATEGORY_RULES:
        if pattern.search(blob):
            return category
    return fallback or "Grocery"


def keep_row(upc: str, name: str) -> bool:
    if not name or len(name.strip()) < 3:
        return False
    if not is_valid_gtin(upc):
        return False
    if upc.startswith("200"):
        return False
    return True


class Catalog:
    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.source_kept = Counter()
        self.source_seen = Counter()

    def add(self, upc: str, item_name: str, brand: str, description: str, pack_size: str, category: str, source: str, weight: int) -> None:
        self.source_seen[source] += 1
        upc = normalize_gtin(upc)
        item_name = str(item_name or "").strip()[:240]
        if not keep_row(upc, item_name):
            return
        brand = str(brand or "").split(",")[0].strip()[:80] or (item_name.split() or ["Unknown"])[0]
        incoming = {
            "upc": upc,
            "item_name": item_name,
            "brand": brand,
            "description": (description or "")[:400] or None,
            "pack_size": (pack_size or "")[:80] or None,
            "size": None,
            "category": category or "Grocery",
            "source": source,
            "weight": int(weight),
            "name_normalized": normalize_name(item_name),
        }
        existing = self.rows.get(upc)
        if existing is None:
            self.rows[upc] = incoming
            self.source_kept[source] += 1
            return
        if len(item_name) > len(existing["item_name"]):
            existing["item_name"] = item_name
            existing["name_normalized"] = incoming["name_normalized"]
        if not existing.get("brand") and brand:
            existing["brand"] = brand
        if not existing.get("description") and incoming["description"]:
            existing["description"] = incoming["description"]
        if not existing.get("pack_size") and incoming["pack_size"]:
            existing["pack_size"] = incoming["pack_size"]
        if incoming["weight"] > existing["weight"]:
            existing["weight"] = incoming["weight"]
            existing["source"] = source
            existing["category"] = incoming["category"]

    def __len__(self) -> int:
        return len(self.rows)


def load_off_tsv(path: str, catalog: Catalog, source: str, fallback_category: str) -> None:
    if not os.path.exists(path) or os.path.getsize(path) < 1000:
        print(f"skip missing {path}", flush=True)
        return
    print(f"reading {source} {path}", flush=True)
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8", errors="replace", newline="") as handle:
        reader = csv.DictReader(handle, delimiter="\t")
        i = 0
        while True:
            try:
                row = next(reader)
            except StopIteration:
                break
            except csv.Error as err:
                print(f"  skip malformed {source} row: {err}", flush=True)
                continue
            i += 1
            code = row.get("code") or ""
            name = row.get("product_name") or row.get("product_name_en") or row.get("generic_name") or ""
            brands = row.get("brands") or ""
            categories = row.get("categories") or row.get("categories_en") or ""
            quantity = row.get("quantity") or ""
            countries = f"{row.get('countries') or ''} {row.get('countries_tags') or ''} {row.get('countries_en') or ''}".lower()
            normalized = normalize_gtin(code)
            if normalized.startswith("750"):
                us_weight = 16
            elif re.search(r"united-states|en:us|usa|mexico|canada", countries):
                us_weight = 14
            else:
                us_weight = 8
            category = classify(f"{categories} {name}", fallback_category)
            catalog.add(code, name, brands, categories, quantity, category, source, us_weight)
            if i % 100000 == 0:
                print(f"  {source} scanned={i:,} unique={len(catalog):,}", flush=True)
    print(f"  {source} done unique={len(catalog):,}", flush=True)


def load_usda_zip(path: str, catalog: Catalog) -> None:
    if not os.path.exists(path) or os.path.getsize(path) < 1000:
        print(f"skip missing {path}", flush=True)
        return
    print(f"reading usda {path}", flush=True)
    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        branded = next((n for n in names if n.split("/")[-1] == "branded_food.csv"), None)
        food = next((n for n in names if n.split("/")[-1] == "food.csv"), None)
        if not branded:
            print(f"  no branded_food.csv in {names[:12]}", flush=True)
            return
        descriptions: dict[str, str] = {}
        if food:
            print(f"  loading food names from {food}", flush=True)
            with zf.open(food) as raw:
                handle = io.TextIOWrapper(raw, encoding="utf-8", errors="replace", newline="")
                reader = csv.DictReader(handle)
                for i, row in enumerate(reader, start=1):
                    if (row.get("data_type") or "").lower() == "branded_food" or not row.get("data_type"):
                        fdc_id = str(row.get("fdc_id") or "")
                        desc = (row.get("description") or "").strip()
                        if fdc_id and desc:
                            descriptions[fdc_id] = desc
                    if i % 200000 == 0:
                        print(f"    food.csv {i:,} names={len(descriptions):,}", flush=True)
        print(f"  food names cached={len(descriptions):,}; reading {branded}", flush=True)
        with zf.open(branded) as raw:
            handle = io.TextIOWrapper(raw, encoding="utf-8", errors="replace", newline="")
            reader = csv.DictReader(handle)
            for i, row in enumerate(reader, start=1):
                upc = row.get("gtin_upc") or row.get("gtinUpc") or ""
                fdc_id = str(row.get("fdc_id") or "")
                name = (
                    descriptions.get(fdc_id)
                    or (row.get("short_description") or "").strip()
                    or " ".join(part for part in [row.get("brand_name"), row.get("branded_food_category")] if part).strip()
                )
                brand = (row.get("brand_name") or row.get("brand_owner") or "").strip()
                category_raw = row.get("branded_food_category") or ""
                pack = row.get("package_weight") or row.get("household_serving_fulltext") or ""
                data_source = (row.get("data_source") or "").upper()
                source = "gs1_gdsn" if "GDSN" in data_source else "usda_fdc"
                weight = 13 if source == "gs1_gdsn" else 12
                catalog.add(upc, name, brand, category_raw, pack, classify(f"{category_raw} {name}", "Grocery"), source, weight)
                if i % 100000 == 0:
                    print(f"  usda scanned={i:,} unique={len(catalog):,}", flush=True)
    print(f"  usda done unique={len(catalog):,}", flush=True)


def load_optional_csv(path: str, catalog: Catalog, source: str) -> None:
    if not os.path.exists(path) or os.path.getsize(path) < 20:
        return
    print(f"reading optional {source} {path}", flush=True)
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8", errors="replace", newline="") as handle:
        sample = handle.read(2048)
        handle.seek(0)
        delimiter = "\t" if sample.count("\t") > sample.count(",") else ","
        reader = csv.DictReader(handle, delimiter=delimiter)
        fields = [name.lower() for name in (reader.fieldnames or [])]
        def pick(row: dict, *keys: str) -> str:
            lower = {k.lower(): v for k, v in row.items() if k}
            for key in keys:
                if lower.get(key):
                    return str(lower[key])
            return ""
        for row in reader:
            upc = pick(row, "upc", "ean", "gtin", "barcode", "code", "gtin_upc")
            name = pick(row, "item_name", "name", "product_name", "title", "description")
            brand = pick(row, "brand", "brands", "brand_name")
            category = pick(row, "category", "categories")
            catalog.add(upc, name, brand, category, "", classify(f"{category} {name}", "Grocery"), source, 7)
    print(f"  {source} done unique={len(catalog):,}", flush=True)


def main() -> int:
    os.makedirs(DUMP_DIR, exist_ok=True)
    catalog = Catalog()
    load_off_tsv(os.path.join(DUMP_DIR, "off-products.csv.gz"), catalog, "open_food_facts", "Grocery")
    load_off_tsv(os.path.join(DUMP_DIR, "opf-products.csv.gz"), catalog, "open_products_facts", "Grocery")
    load_off_tsv(os.path.join(DUMP_DIR, "obf-products.csv.gz"), catalog, "open_beauty_facts", "Grocery")
    load_usda_zip(os.path.join(DUMP_DIR, "usda-branded.zip"), catalog)
    for name, source in (
        ("github-upcs.csv", "github_public"),
        ("ean-public.csv", "ean_public"),
        ("upcitemdb.csv", "barcode_public"),
    ):
        load_optional_csv(os.path.join(DUMP_DIR, name), catalog, source)

    os.makedirs(os.path.dirname(OUT_CSV) or ".", exist_ok=True)
    with open(OUT_CSV, "w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=["upc", "item_name", "brand", "description", "pack_size", "size", "category", "source", "weight", "name_normalized"],
        )
        writer.writeheader()
        for row in catalog.rows.values():
            writer.writerow({k: row.get(k) or "" for k in writer.fieldnames})

    stats = {
        "unique_gtins": len(catalog),
        "source_scanned": dict(catalog.source_seen),
        "source_first_seen": dict(catalog.source_kept),
        "output": OUT_CSV,
    }
    with open(STATS_PATH, "w", encoding="utf-8") as handle:
        json.dump(stats, handle, indent=2)
    print(json.dumps(stats, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
