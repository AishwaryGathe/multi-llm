import { providers } from "./provider-config.js";

export function providerOrder(preferred, fallback) {
  return fallback ? [preferred, ...Object.keys(providers).filter((id) => id !== preferred)] : [preferred];
}
