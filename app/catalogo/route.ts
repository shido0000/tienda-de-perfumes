import { NextResponse, type NextRequest } from "next/server";
import { catalogQueryString, parseCatalogParams } from "@/lib/catalog-query";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  const raw = Object.fromEntries(req.nextUrl.searchParams.entries());
  const params = parseCatalogParams(raw);
  const qs = catalogQueryString(params);
  const url = new URL("/", req.url);
  url.search = qs;
  return NextResponse.redirect(url, 308);
}
