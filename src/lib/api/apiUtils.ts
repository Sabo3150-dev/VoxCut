/**
 * Shared local catalog namespace and request metadata.
 */

const API_BASE_URL = "/voxcut-catalog";

/**
 * Catalog metadata. No credentials are required for bundled assets.
 */
export function getApiHeaders(): HeadersInit {
  const headers: HeadersInit = {
    "Content-Type": "application/json",
  };

  return headers;
}

/**
 * Get the local catalog namespace used by cache keys and asset routes.
 */
export function getApiBaseUrl(): string {
  return API_BASE_URL;
}
