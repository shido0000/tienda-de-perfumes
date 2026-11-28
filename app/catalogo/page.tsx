import { permanentRedirect } from "next/navigation";
import { catalogQueryString, parseCatalogParams } from "@/lib/catalog-query";

export default async function CatalogoPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = parseCatalogParams(await searchParams);
  const qs = catalogQueryString(params);
  permanentRedirect(qs ? `/?${qs}` : "/");
}
