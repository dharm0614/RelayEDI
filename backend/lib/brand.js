export const APP_NAME = process.env.APP_NAME || "Relay";
export const APP_DOMAIN = "relayedi.com";
export const PUBLIC_ORIGIN = `https://${APP_DOMAIN}`;
export const DEFAULT_FROM = `Relay <noreply@${APP_DOMAIN}>`;
export const LEGACY_HOSTS = ["invoiceocr.app", "www.invoiceocr.app"];
export const APP_HOSTS = [APP_DOMAIN, `www.${APP_DOMAIN}`, ...LEGACY_HOSTS];
