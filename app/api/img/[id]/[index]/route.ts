import { prisma } from "@/lib/db";
import { parseJson } from "@/lib/json";

/**
 * Sirve una foto de producto desde la base con caché agresiva.
 *
 * Las fotos subidas desde el panel se guardan como data URL (base64) dentro del
 * registro del producto. Antes, cada HTML/JSON las incluía inline: la portada
 * pesaba ~15 MB (18 perfumes × ~800 KB) y el navegador no podía cachearlas, por
 * eso la web se sentía lenta aunque hubiera pocos productos.
 *
 * Esta ruta las entrega aparte: el navegador y la CDN de Vercel las cachean un
 * año (`immutable`), así que una segunda visita ya no descarga ninguna imagen.
 *
 *   GET /api/img/{productId}/{index}
 */
export const dynamic = "force-dynamic";

const DATA_URL = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/;

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; index: string }> },
) {
  const { id, index } = await params;
  const productId = decodeURIComponent(id);
  const imageIndex = Number.parseInt(index, 10);

  if (!productId || !Number.isInteger(imageIndex) || imageIndex < 0) {
    return new Response("Imagen inválida", { status: 400 });
  }

  const product = await prisma.product
    .findUnique({ where: { id: productId }, select: { images: true } })
    .catch(() => null);

  const images = parseJson<string[]>(product?.images, []);
  const url = Array.isArray(images) ? images[imageIndex] : undefined;
  if (!url) {
    return new Response("Imagen no encontrada", { status: 404 });
  }

  // Una URL externa (http/https): redirigimos para no duplicar tráfico.
  // Response.redirect exige URL absoluta (con una relativa lanza 500), así que
  // se usa el header Location, que sí acepta rutas relativas.
  if (!url.startsWith("data:")) {
    // Fila corrupta: se llegó a guardar la propia URL /api/img en la BD (bug
    // histórico del editor). Redirigir acá sería un bucle infinito.
    if (url.startsWith("/api/img/")) return new Response("Imagen no encontrada", { status: 404 });
    return new Response(null, { status: 302, headers: { Location: url } });
  }

  const match = DATA_URL.exec(url);
  if (!match) {
    return new Response("Formato de imagen no soportado", { status: 415 });
  }

  const [, mime, base64] = match;
  const buffer = Buffer.from(base64, "base64");

  return new Response(buffer, {
    status: 200,
    headers: {
      "Content-Type": mime,
      // El contenido de una posición concreta se considera estable, pero si el
      // dueño reemplaza la foto la URL nueva lleva un `?v` (updatedAt) distinto
      // y el navegador pide la versión fresca. 1 día cubre a quien entre sin `?v`.
      "Cache-Control": "public, max-age=86400",
      "Content-Length": String(buffer.byteLength),
    },
  });
}
