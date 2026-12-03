import { parseJson } from "./json";

/**
 * Versión para el cache-bust de las fotos servidas por /api/img.
 *
 * Esas rutas responden con `Cache-Control` largo: si el dueño reemplaza la
 * foto, la URL tiene que cambiar para que el navegador pida la nueva. Usamos
 * el `updatedAt` del producto (epoch ms): al editar, la URL lleva un `?v`
 * distinto y la imagen vieja queda invalidada al instante.
 */
export function imageVersion(value: unknown): string | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? String(ms) : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

export function publicImageUrl(
  productId: string,
  index: number,
  url: string | undefined | null,
  version?: unknown,
): string {
  if (!url) return "";
  if (url.startsWith("data:") || url.startsWith("blob:")) {
    const base = `/api/img/${encodeURIComponent(productId)}/${index}`;
    const v = imageVersion(version);
    return v ? `${base}?v=${v}` : base;
  }
  return url;
}

export function publicImages(productId: string, images: unknown, version?: unknown): string[] {
  const parsed = parseJson<unknown>(images, []);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((url, index) =>
      publicImageUrl(productId, index, typeof url === "string" ? url : "", version),
    )
    .filter(Boolean);
}

export function withPublicImages<T extends { id: string }>(
  p: T,
): Omit<T, "images"> & { images: string[] } {
  const version = (p as { updatedAt?: unknown }).updatedAt;
  return { ...p, images: publicImages(p.id, (p as { images?: unknown }).images, version) };
}

export function withPublicImagesAll<T extends { id: string }>(
  list: T[] | null | undefined,
): (Omit<T, "images"> & { images: string[] })[] {
  if (!list || list.length === 0) return [];
  return list.map(withPublicImages);
}
