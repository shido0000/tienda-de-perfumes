import { NextResponse, type NextRequest } from "next/server";
import { catalogQueryString, parseCatalogParams } from "@/lib/catalog-query";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  const raw = Object.fromEntries(req.nextUrl.searchParams.entries());
  const params = parseCatalogParams(raw);
  const qs = catalogQueryString(params);
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0].trim();
  const host = forwardedHost ?? req.headers.get("host")?.trim();
  const protocol = req.headers.get("x-forwarded-proto")?.split(",")[0].trim() ?? "https";
  const base = host ? `${protocol}://${host}` : process.env.NEXT_PUBLIC_SITE_URL ?? req.url;
  const url = new URL("/", base);
  url.search = qs;
  return NextResponse.redirect(url, 308);
}
