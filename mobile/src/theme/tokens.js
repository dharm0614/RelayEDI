/** Shared design tokens. Keep in sync with frontend/src/theme/tokens.js */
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

export const space = { 4: 4, 8: 8, 12: 12, 16: 16, 24: 24, 32: 32, 48: 48 };
export const radius = { control: 6, card: 8 };
export const duration = { fast: 160 };
export const tapMin = 44;

export const type = {
  page: { fontSize: 30, fontWeight: "600" },
  section: { fontSize: 18, fontWeight: "600" },
  body: { fontSize: 15, fontWeight: "400" },
  caption: { fontSize: 12, fontWeight: "400" },
};

export const PROCESS_STEPS = [
  { id: "uploaded", label: "Uploaded" },
  { id: "ocr", label: "OCR" },
  { id: "upc", label: "UPC match" },
  { id: "edi", label: "EDI ready" },
];

export const inputStyle = {
  marginTop: 8,
  borderWidth: 1,
  borderColor: colors.gray[200],
  borderRadius: radius.control,
  height: 40,
  paddingHorizontal: 12,
  backgroundColor: colors.bg,
  color: colors.ink,
  fontSize: 15,
};

export const primaryButton = {
  marginTop: 16,
  backgroundColor: colors.ink,
  borderRadius: radius.control,
  minHeight: tapMin,
  paddingVertical: 12,
  paddingHorizontal: 16,
  alignItems: "center",
  justifyContent: "center",
};

export const secondaryButton = {
  marginTop: 12,
  backgroundColor: colors.bg,
  borderWidth: 1,
  borderColor: colors.gray[200],
  borderRadius: radius.control,
  minHeight: tapMin,
  paddingVertical: 12,
  paddingHorizontal: 16,
  alignItems: "center",
  justifyContent: "center",
};
