/** Shared design tokens. Keep in sync with index.css and mobile/src/theme/tokens.js */
export const colors = {
  ink: "#0A0A0A",
  bg: "#FFFFFF",
  card: "#F5F5F5",
  gray: {
    950: "#0A0A0A",
    900: "#171717",
    800: "#262626",
    700: "#404040",
    500: "#737373",
    400: "#A3A3A3",
    200: "#E5E5E5",
    100: "#F5F5F5",
  },
  success: "#15803d",
  danger: "#b91c1c",
  pending: "#b45309",
};

export const space = {
  4: 4,
  8: 8,
  12: 12,
  16: 16,
  24: 24,
  32: 32,
  48: 48,
};

export const radius = {
  control: 6,
  card: 8,
};

export const duration = {
  fast: 160,
};

export const type = {
  page: { size: 30, weight: 600, lineHeight: 1.2 },
  section: { size: 18, weight: 600, lineHeight: 1.3 },
  body: { size: 15, weight: 400, lineHeight: 1.5 },
  caption: { size: 12, weight: 400, lineHeight: 1.4 },
};

export const PROCESS_STEPS = [
  { id: "uploaded", label: "Uploaded" },
  { id: "ocr", label: "OCR" },
  { id: "upc", label: "UPC match" },
  { id: "edi", label: "EDI ready" },
];
