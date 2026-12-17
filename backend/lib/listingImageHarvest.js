/**
 * Listing-image GTIN harvest helpers.
 * Images come from identified product listings only — never Google Images.
 */
import { extractSize } from "../services/sizeExtractorService.js";
import { brandOverlaps } from "../services/gapWebSearchService.js";
import { normalizeGtin } from "./gtin.js";
import { looksLiveGtin, scoreHarvestHit, shouldWriteLive, SEED_BRANDS } from "./mexicanRetailHarvest.js";

export const LISTING_IMAGE_CAP = Number(process.env.MEXICAN_HARVEST_IMAGE_CAP || 10);
export const LISTING_IMAGE_SOURCE = "listing_image";

export function isGoogleImageHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      /(^|\.)google\./.test(host) ||
      /(^|\.)gstatic\.com$/.test(host) ||
      /(^|\.)googleusercontent\.com$/.test(host) ||
      /(^|\.)ggpht\.com$/.test(host)
    );
  } catch {
    return true;
  }
}

export function isUsableListingImageUrl(url) {
  if (!url || typeof url !== "string") return false;
  if (!/^https?:\/\//i.test(url)) return false;
  if (isGoogleImageHost(url)) return false;
  if (/\.(svg)(\?|$)/i.test(url)) return false;
  if (/\/(logo|sprites?|icon|pixel|1x1|gno|yoda|flyout|yourprime)\b/i.test(url)) return false;
  if (/\/images\/G\//i.test(url)) return false;
  return true;
}

export function picturesFromMercadoLibreItem(item) {
  const listingUrl = item?.permalink || (item?.id ? `https://articulo.mercadolibre.com.mx/${item.id}` : null);
  const listingTitle = String(item?.title || "").replace(/\s+/g, " ").trim();
  const out = [];
  for (const pic of item?.pictures || []) {
    const url = pic.secure_url || pic.url;
    if (!isUsableListingImageUrl(url)) continue;
    out.push({
      url,
      listingUrl,
      listingTitle,
      listingSource: "mercadolibre",
    });
  }
  if (!out.length && isUsableListingImageUrl(item?.thumbnail)) {
    out.push({
      url: item.thumbnail,
      listingUrl,
      listingTitle,
      listingSource: "mercadolibre",
    });
  }
  return out;
}

export function extractGalleryImageUrls(html, pageUrl, { limit = 8 } = {}) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    if (out.length >= limit) return;
    let url = String(raw || "")
      .replace(/&amp;/g, "&")
      .replace(/^\/\//, "https://")
      .trim();
    if (url.startsWith("/") && pageUrl) {
      try {
        url = new URL(url, pageUrl).toString();
      } catch {
        return;
      }
    }
    if (!isUsableListingImageUrl(url)) return;
    const key = url.split("?")[0];
    if (seen.has(key)) return;
    seen.add(key);
    out.push(url);
  };

  const text = String(html || "");
  const og = text.match(/property=["']og:image["'][^>]*content=["']([^"']+)/i) || text.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  if (og) push(og[1]);

  const jsonLd = [...text.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const block of jsonLd) {
    try {
      const parsed = JSON.parse(block[1]);
      const nodes = Array.isArray(parsed) ? parsed : parsed?.["@graph"] ? parsed["@graph"] : [parsed];
      for (const node of nodes) {
        const images = [].concat(node?.image || node?.images || []);
        for (const image of images) {
          push(typeof image === "string" ? image : image?.url || image?.contentUrl);
        }
      }
    } catch {
      /* ignore */
    }
  }

  const attrs = [
    /data-old-hires=["']([^"']+)/gi,
    /data-src=["']([^"']+\.(?:jpe?g|png|webp)[^"']*)/gi,
    /srcset=["']([^"']+)/gi,
    /src=["'](https?:\/\/[^"']+\.(?:jpe?g|png|webp)[^"']*)/gi,
  ];
  for (const re of attrs) {
    let match;
    while ((match = re.exec(text)) && out.length < limit) {
      const blob = match[1];
      for (const part of blob.split(/[\s,]+/)) {
        if (/^https?:\/\//i.test(part) || part.startsWith("//") || part.startsWith("/")) push(part);
      }
    }
  }
  return out;
}

export function ebayListingLooksMexicanBrand(listing, queryName) {
  const title = listing?.title || listing?.listingTitle || "";
  if (!brandOverlaps(queryName, title, listing?.brand)) return false;
  const loc = `${listing?.location || ""} ${listing?.seller || ""} ${listing?.url || listing?.listingUrl || ""}`.toLowerCase();
  const onMxSite = /ebay\.com\.mx/.test(loc);
  const inMexico = /mexico|m[eé]xico|\bmx\b/.test(loc);
  const mexicanBrand = SEED_BRANDS.some((brand) => title.toLowerCase().includes(String(brand).toLowerCase()));
  return onMxSite || inMexico || mexicanBrand;
}

export function extractEbayItemUrls(html, pageUrl, queryName, { limit = 4 } = {}) {
  const out = [];
  const seen = new Set();
  const re = /href=["'](https?:\/\/www\.ebay\.(?:com\.mx|com)\/itm\/[^"']+)/gi;
  let match;
  while ((match = re.exec(String(html || ""))) && out.length < limit) {
    const url = match[1].replace(/&amp;/g, "&").split("?")[0];
    if (seen.has(url)) continue;
    const around = String(html).slice(Math.max(0, match.index - 200), match.index + 280);
    const titleMatch = around.match(/alt=["']([^"']{4,160})["']/) || around.match(/>([^<]{8,160})</);
    const title = titleMatch ? titleMatch[1] : "";
    const listing = { url, title, listingUrl: url, listingTitle: title };
    if (!ebayListingLooksMexicanBrand(listing, queryName)) continue;
    seen.add(url);
    out.push(listing);
  }
  if (!out.length && pageUrl) {
    /* keep none rather than unfiltered eBay results */
  }
  return out;
}

export function extractAmazonProductUrls(html, pageUrl, { limit = 3 } = {}) {
  const out = [];
  const seen = new Set();
  const re = /\/dp\/([A-Z0-9]{8,})/gi;
  let match;
  while ((match = re.exec(String(html || ""))) && out.length < limit) {
    const asin = match[1];
    if (seen.has(asin)) continue;
    seen.add(asin);
    try {
      out.push(new URL(`/dp/${asin}`, pageUrl || "https://www.amazon.com.mx/").toString());
    } catch {
      out.push(`https://www.amazon.com.mx/dp/${asin}`);
    }
  }
  return out;
}

export function offSearchQueries(queryName) {
  const full = String(queryName || "").replace(/\s+/g, " ").trim();
  const noSize = full
    .replace(/\b\d+([.,]\d+)?\s*(fl\.?\s*)?(ml|l\b|oz|g\b|kg|lt|lts)\b/gi, " ")
    .replace(/[()/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const tokens = noSize.split(/\s+/).filter(Boolean);
  const out = [];
  const push = (value) => {
    if (value && value.length >= 3 && !out.includes(value)) out.push(value);
  };
  push(full);
  push(noSize);
  if (tokens.length > 2) push(tokens.slice(0, 2).join(" "));
  if (tokens[0]) push(tokens[0]);
  return out.slice(0, 4);
}

export function offProductImageUrls(product, { limit = 6 } = {}) {
  const out = [];
  const seen = new Set();
  const push = (url) => {
    if (!isUsableListingImageUrl(url) || out.length >= limit) return;
    const key = url.split("?")[0];
    if (seen.has(key)) return;
    seen.add(key);
    out.push(url);
  };
  const images = product?.images || {};
  const code = String(product?.code || "").replace(/\D/g, "");
  const path = code.length >= 8
    ? (code.length <= 8 ? code : `${code.slice(0, 3)}/${code.slice(3, 6)}/${code.slice(6, 9)}/${code.slice(9)}`)
    : "";
  const rank = (id) =>
    /packaging/i.test(id) ? 0 : /nutrition/i.test(id) ? 1 : /ingredients/i.test(id) ? 2 : /front/i.test(id) ? 9 : 5;
  if (path) {
    const named = Object.entries(images)
      .filter(([imgid]) => !/^\d+$/.test(imgid) && imgid && images[imgid]?.rev != null)
      .sort((a, b) => rank(a[0]) - rank(b[0]));
    for (const [imgid, meta] of named) {
      push(`https://images.openfoodfacts.org/images/products/${path}/${imgid}.${meta.rev}.full.jpg`);
    }
  }
  for (const key of ["image_packaging_url", "image_nutrition_url", "image_ingredients_url", "image_url", "image_front_url"]) {
    push(product?.[key]);
  }
  const selected = product?.selected_images || {};
  for (const slot of Object.values(selected)) {
    const display = slot?.display || slot?.small || {};
    for (const url of Object.values(display)) push(url);
  }
  return out;
}

export function capListingImages(images, cap = LISTING_IMAGE_CAP) {
  const seen = new Set();
  const out = [];
  for (const image of images || []) {
    const url = image?.url || image;
    if (!isUsableListingImageUrl(url)) continue;
    const key = url.split("?")[0];
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(typeof image === "string" ? { url: image } : image);
    if (out.length >= cap) break;
  }
  return out;
}

/** Spread the cap across listing sources so two independent photos can agree. */
export function capListingImagesBySource(images, cap = LISTING_IMAGE_CAP) {
  const buckets = new Map();
  for (const image of images || []) {
    const url = image?.url || image;
    if (!isUsableListingImageUrl(url)) continue;
    const src = image?.listingSource || "other";
    if (!buckets.has(src)) buckets.set(src, []);
    buckets.get(src).push(typeof image === "string" ? { url: image } : image);
  }
  const out = [];
  const seen = new Set();
  let progressed = true;
  while (out.length < cap && progressed) {
    progressed = false;
    for (const list of buckets.values()) {
      while (list.length && out.length < cap) {
        const image = list.shift();
        const key = String(image.url).split("?")[0];
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(image);
        progressed = true;
        break;
      }
    }
  }
  return out;
}

export function listingImageReading({ upc, visibleName, visibleSize, listingTitle, listingUrl, imageUrl, method, listingSource }) {
  const name = String(visibleName || listingTitle || "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    upc: normalizeGtin(upc),
    item_name: name.slice(0, 240),
    brand: null,
    size: visibleSize || extractSize(name) || extractSize(listingTitle) || null,
    source: LISTING_IMAGE_SOURCE,
    image_url: imageUrl,
    listing_url: listingUrl || null,
    listing_source: listingSource || null,
    decode_method: method || "decode",
  };
}

export function confirmIndependentImages(readings) {
  const byUpc = new Map();
  for (const reading of readings || []) {
    if (!reading?.upc || !looksLiveGtin(reading.upc)) continue;
    const list = byUpc.get(reading.upc) || [];
    list.push(reading);
    byUpc.set(reading.upc, list);
  }
  const confirmed = [];
  const unconfirmed = [];
  for (const [, list] of byUpc) {
    const images = new Set(list.map((row) => (row.image_url || "").split("?")[0]));
    const listings = new Set(list.map((row) => row.listing_url || row.image_url));
    if (images.size >= 2 || listings.size >= 2) {
      confirmed.push({
        ...list[0],
        confirmed: true,
        confirm_reason: "two_images",
        sources: ["listing_image", "listing_image"],
      });
    } else {
      unconfirmed.push({ ...list[0], confirmed: false, needs_lookup: true });
    }
  }
  return { confirmed, unconfirmed };
}

export function scoreListingImageHit(queryName, querySize, hit) {
  const sourceCount = hit.confirmed && hit.confirm_reason === "two_images" ? 2 : 1;
  const scored = scoreHarvestHit({ queryName, querySize, hit, sourceCount });
  scored.source = LISTING_IMAGE_SOURCE;
  scored.confirmed = Boolean(hit.confirmed);
  return scored;
}

export function shouldWriteListingImage(scored) {
  return Boolean(shouldWriteLive(scored) && scored.confirmed);
}

export function emptyImagePassLog(query) {
  return {
    query,
    images_fetched: 0,
    decodes_attempted: 0,
    decodes_succeeded: 0,
    vision_attempted: 0,
    rejected: [],
    resolved: false,
    confirm_reason: null,
    decoded_gtins: [],
  };
}
