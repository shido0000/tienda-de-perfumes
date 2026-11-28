"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MagnifyingGlass, SlidersHorizontal, X } from "@phosphor-icons/react/dist/ssr";
import { ProductCard } from "./ProductCard";
import { Reveal } from "./Reveal";
import { EmptyState } from "./EmptyState";
import type { CategoryDTO, ProductDTO } from "@/lib/types";
import { useSettings } from "@/lib/settings-context";
import { useSiteTexts } from "@/lib/use-site-texts";
import { cleanEditableText } from "@/lib/editable-text";
import { catalogQueryString, type CatalogParams } from "@/lib/catalog-query";
import { isSoldOut as isVariantSoldOut } from "@/lib/variants";

type Sort = "new" | "price-asc" | "price-desc" | "name";

/**
 * Catálogo con filtros combinables. Cada cambio dispara una consulta que
 * cancela la anterior, así una respuesta lenta no pisa a una más nueva.
 */
export function CatalogGrid({
  initialProducts,
  categories: initialCategories,
  wishlistIds,
  signedIn,
  title,
  intro,
  initialParams,
  initialTotal,
  initialTotalPages,
}: {
  initialProducts: ProductDTO[];
  categories: string[];
  wishlistIds: string[];
  signedIn: boolean;
  title?: string;
  intro?: string;
  initialParams: CatalogParams;
  initialTotal: number;
  initialTotalPages: number;
}) {
  const router = useRouter();
  const [query, setQuery] = useState(initialParams.q);
  const { settings } = useSettings();
  const t = useSiteTexts();
  const waHref = `https://wa.me/${settings.whatsapp}?text=${encodeURIComponent(
    `Hola ${settings.brand}, busco un perfume que no está en el catálogo.`,
  )}`;
  const [category, setCategory] = useState(initialParams.category || "all");
  const [brand, setBrand] = useState(initialParams.brand || "all");
  const [inStock, setInStock] = useState(initialParams.inStock);
  const [occasion, setOccasion] = useState(initialParams.occasion || "all");
  const [gender, setGender] = useState(initialParams.gender || "all");
  const [min, setMin] = useState(initialParams.min === null ? "" : String(initialParams.min));
  const [max, setMax] = useState(initialParams.max === null ? "" : String(initialParams.max));
  const [sort, setSort] = useState<Sort>(initialParams.sort);
  const [page, setPage] = useState(initialParams.page);

  const [products, setProducts] = useState<ProductDTO[]>(initialProducts);
  const [total, setTotal] = useState(initialTotal);
  const [totalPages, setTotalPages] = useState(initialTotalPages);
  const [loading, setLoading] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [showFilters, setShowFilters] = useState(false);

  const [categories, setCategories] = useState<string[]>(initialCategories);
  const [brands, setBrands] = useState<string[]>(() =>
    [...new Set(initialProducts.map((p) => p.brand))].sort(),
  );

  // Categorías administrables: la página ya las envió por SSR, así que sólo
  // se piden a la API cuando no vienen en los props.
  useEffect(() => {
    if (initialCategories.length) return;
    fetch("/api/categories")
      .then((r) => r.json())
      .then((d: { categories?: CategoryDTO[] }) => {
        const names = (d.categories ?? []).map((c) => c.name);
        if (names.length) setCategories(names);
      })
      .catch(() => {});
  }, [initialCategories.length]);

  const activeFilters =
    (category !== "all" ? 1 : 0) +
    (brand !== "all" ? 1 : 0) +
    (inStock ? 1 : 0) +
    (occasion !== "all" ? 1 : 0) +
    (gender !== "all" ? 1 : 0) +
    (min.trim() ? 1 : 0) +
    (max.trim() ? 1 : 0);

  const filterKey = JSON.stringify([
    query,
    category,
    brand,
    inStock,
    occasion,
    gender,
    min,
    max,
    sort,
    page,
  ]);
  const previousFilters = useRef<string | null>(null);

  useEffect(() => {
    const previous = previousFilters.current;
    previousFilters.current = filterKey;
    if (previous === null || previous === filterKey) return;

    const currentParams: CatalogParams = {
      q: query.trim(),
      category,
      brand,
      inStock,
      occasion,
      gender,
      min: min.trim() === "" ? null : Number(min.trim()),
      max: max.trim() === "" ? null : Number(max.trim()),
      sort,
      page,
    };
    const qs = catalogQueryString(currentParams);
    router.replace(qs ? `/?${qs}` : "/", { scroll: false });

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/products?${qs}`, { signal: controller.signal });
        const data = await res.json();
        const list: ProductDTO[] = data.products ?? [];
        startTransition(() => {
          setProducts(list);
          setTotal(Number(data.total ?? list.length));
          setTotalPages(Number(data.totalPages ?? 1));
          setBrands((prev) => [...new Set([...prev, ...list.map((p) => p.brand)])].sort());
        });
      } catch (e) {
        if ((e as Error).name !== "AbortError") {
          setProducts([]);
          setTotal(0);
          setTotalPages(1);
        }
      } finally {
        setLoading(false);
      }
    }, 280);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [filterKey, router]);

  const clear = () => {
    setQuery("");
    setCategory("all");
    setBrand("all");
    setInStock(false);
    setOccasion("all");
    setGender("all");
    setMin("");
    setMax("");
    setSort("new");
    setPage(1);
  };

  const busy = loading || isPending;
  const filtered = activeFilters > 0 || query.trim().length > 0;

  // Los perfumes agotados no se mezclan con los disponibles: van a una
  // sección aparte ("Próximamente") para que el cliente vea primero lo que
  // puede reservar hoy.
  const isSoldOut = (p: ProductDTO) => isVariantSoldOut(p);
  const available = products.filter((p) => !isSoldOut(p));
  const comingSoon = products.filter(isSoldOut);

  const control =
    "rounded-control border border-line bg-surface px-3 py-2.5 text-sm text-ink transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

  const goToPage = (next: number) => {
    setPage(Math.max(1, Math.min(totalPages, next)));
  };

  const filterPanel = (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className="block">
        <span className="text-xs uppercase tracking-[0.1em] text-muted">{t.filterCategory}</span>
        <select
          value={category}
          onChange={(e) => {
            setCategory(e.target.value);
            setPage(1);
          }}
          className={`${control} mt-1.5 w-full`}
        >
          <option value="all">{t.optAllCategories}</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>

      <label className="block">
        <span className="text-xs uppercase tracking-[0.1em] text-muted">{t.filterBrand}</span>
        <select
          value={brand}
          onChange={(e) => {
            setBrand(e.target.value);
            setPage(1);
          }}
          className={`${control} mt-1.5 w-full`}
        >
          <option value="all">{t.optAllBrands}</option>
          {brands.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
      </label>

      <label className="block">
        <span className="text-xs uppercase tracking-[0.1em] text-muted">{t.filterGender}</span>
        <select
          value={gender}
          onChange={(e) => {
            setGender(e.target.value);
            setPage(1);
          }}
          className={`${control} mt-1.5 w-full`}
        >
          <option value="all">{t.optAllGenders}</option>
          <option value="MUJER">{t.genderWoman}</option>
          <option value="HOMBRE">{t.genderMan}</option>
          <option value="UNISEX">{t.genderUnisex}</option>
        </select>
      </label>

      <label className="block">
        <span className="text-xs uppercase tracking-[0.1em] text-muted">{t.filterOccasion}</span>
        <select
          value={occasion}
          onChange={(e) => {
            setOccasion(e.target.value);
            setPage(1);
          }}
          className={`${control} mt-1.5 w-full`}
        >
          <option value="all">{t.optAllOccasions}</option>
          <option value="DIA">{t.occasionDay}</option>
          <option value="NOCHE">{t.occasionNight}</option>
          <option value="AMBAS">{t.occasionBoth}</option>
        </select>
      </label>

      <div>
        <span className="text-xs uppercase tracking-[0.1em] text-muted">{t.filterPrice}</span>
        <div className="mt-1.5 flex items-center gap-2">
          <input
            value={min}
            onChange={(e) => {
              setMin(e.target.value.replace(/[^\d.]/g, ""));
              setPage(1);
            }}
            placeholder={t.filterMinPrice}
            inputMode="decimal"
            aria-label={t.filterMinPrice}
            className={`${control} w-full tabular-nums`}
          />
          <span className="text-muted">–</span>
          <input
            value={max}
            onChange={(e) => {
              setMax(e.target.value.replace(/[^\d.]/g, ""));
              setPage(1);
            }}
            placeholder={t.filterMaxPrice}
            inputMode="decimal"
            aria-label={t.filterMaxPrice}
            className={`${control} w-full tabular-nums`}
          />
        </div>
      </div>

      <label className="block">
        <span className="text-xs uppercase tracking-[0.1em] text-muted">{t.filterSort}</span>
        <select
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as Sort);
            setPage(1);
          }}
          className={`${control} mt-1.5 w-full`}
        >
          <option value="new">{t.sortNewest}</option>
          <option value="price-asc">{t.sortPriceAsc}</option>
          <option value="price-desc">{t.sortPriceDesc}</option>
          <option value="name">{t.sortName}</option>
        </select>
      </label>

      <label className="flex items-center gap-2 self-end pb-2 text-sm text-ink sm:col-span-2 lg:col-span-4">
        <input
          type="checkbox"
          checked={inStock}
          onChange={(e) => {
            setInStock(e.target.checked);
            setPage(1);
          }}
          className="h-4 w-4 rounded border-line accent-primary"
        />
        {t.filterOnlyStock}
      </label>
    </div>
  );

  return (
    <section id="catalogo" className="mx-auto w-full max-w-6xl px-4 sm:px-6">
      <div className="flex flex-col gap-5 border-b border-line pb-6 md:flex-row md:items-end md:justify-between">
        <div>
          <h2 className="text-h2">{cleanEditableText(title, "Catálogo")}</h2>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">
            {cleanEditableText(
              intro,
              "Filtrá por familia olfativa, marca o precio para encontrar tu fragancia.",
            )}
          </p>
        </div>

        <div className="flex w-full flex-col gap-3 sm:flex-row md:w-auto">
          <div className="relative flex-1 md:w-64">
            <MagnifyingGlass
              size={16}
              weight="duotone"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
            />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder={t.filterSearchPlaceholder}
              aria-label={t.filterSearchAria}
              className="w-full rounded-control border border-line bg-surface py-2.5 pl-9 pr-3 text-sm text-ink placeholder:text-muted transition-colors hover:border-primary/60 focus-visible:outline-none"
            />
          </div>

          <button
            onClick={() => setShowFilters((v) => !v)}
            aria-expanded={showFilters}
            className={`flex items-center justify-center gap-1.5 ${control} whitespace-nowrap`}
          >
            <SlidersHorizontal size={15} />
            {t.filterToggle}
            {activeFilters > 0 && (
              <span className="ml-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-on-primary">
                {activeFilters}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* El panel lo controla el botón Filtros en TODOS los tamaños: antes
          `md:block` lo dejaba siempre abierto en escritorio y el botón parecía
          no hacer nada. */}
      <div className={`${showFilters ? "mt-5 block" : "mt-5 hidden"}`}>
        {filterPanel}
      </div>

      {activeFilters > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">{t.activeFiltersLabel}</span>
          {category !== "all" && (
            <Chip
              label={category}
              onClear={() => {
                setCategory("all");
                setPage(1);
              }}
            />
          )}
          {brand !== "all" && (
            <Chip
              label={brand}
              onClear={() => {
                setBrand("all");
                setPage(1);
              }}
            />
          )}
          {gender !== "all" && (
            <Chip
              label={gender === "MUJER" ? t.genderWoman : gender === "HOMBRE" ? t.genderMan : t.genderUnisex}
              onClear={() => {
                setGender("all");
                setPage(1);
              }}
            />
          )}
          {inStock && (
            <Chip
              label={t.filterInStockChip}
              onClear={() => {
                setInStock(false);
                setPage(1);
              }}
            />
          )}
          {(min.trim() || max.trim()) && (
            <Chip
              label={`${min || "0"} – ${max || "∞"}`}
              onClear={() => {
                setMin("");
                setMax("");
                setPage(1);
              }}
            />
          )}
          <button
            onClick={clear}
            className="text-xs text-primary underline hover:no-underline"
          >
            {t.clearFilters}
          </button>
        </div>
      )}

      {busy && products.length === 0 ? (
        <div className="mt-10 grid gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i}>
              <div className="skeleton aspect-[4/5] w-full rounded-card" />
              <div className="skeleton mt-4 h-3 w-24 rounded" />
              <div className="skeleton mt-2 h-5 w-40 rounded" />
            </div>
          ))}
        </div>
      ) : products.length === 0 ? (
        filtered ? (
          <div className="mt-16 flex flex-col items-center rounded-card border border-dashed border-line px-6 py-16 text-center">
            <p className="font-display text-h3 text-ink">{t.emptySearchTitle}</p>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">
              {query.trim()
                ? t.emptySearchQuery
                : t.emptySearchFilters}
            </p>
            <button
              onClick={clear}
              className="mt-5 rounded-control border border-line px-4 py-2 text-sm text-ink transition-colors duration-200 ease-theme hover:border-primary hover:text-primary"
            >
              {t.emptySearchCta}
            </button>
          </div>
        ) : (
          <div className="mt-16">
            <EmptyState
              title={t.emptyCatalogTitle}
              description={t.emptyCatalogBody}
              actionLabel={t.emptyCatalogCta}
              actionHref="/admin"
            />
          </div>
        )
      ) : (
        <>
          {available.length > 0 ? (
            <>
              <p className="mt-6 text-xs text-muted">
                {total} {total === 1 ? t.countProductSingular : t.countProductPlural}
                {totalPages > 1 ? ` · página ${page} de ${totalPages}` : ""}
              </p>
              <div className="mt-4 grid grid-cols-1 gap-x-10 gap-y-14 sm:grid-cols-2 lg:grid-cols-3">
                {available.map((p) => (
                  <div key={p.id} className="h-full">
                    <ProductCard
                      product={p}
                      initialSaved={wishlistIds.includes(p.id)}
                      signedIn={signedIn}
                    />
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="mt-10 rounded-card border border-dashed border-line px-6 py-10 text-center">
              <p className="font-display text-h3 text-ink">{t.emptySearchTitle}</p>
              <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
                Ahora mismo no hay unidades de lo que buscás. Mirá abajo lo que está por
                llegar, o escribinos por WhatsApp y te avisamos.
              </p>
            </div>
          )}

          {comingSoon.length > 0 && (
            <section aria-labelledby="proximamente" className="mt-20 border-t border-line pt-12">
              <h3 id="proximamente" className="text-h2 text-ink">
                {t.comingSoonTitle}
              </h3>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
                {t.comingSoonIntro}
              </p>
              <div className="mt-6 grid grid-cols-1 gap-x-10 gap-y-14 sm:grid-cols-2 lg:grid-cols-3">
                {comingSoon.map((p, i) => (
                  <Reveal key={p.id} delay={(i % 3) * 90} className="h-full">
                    <ProductCard
                      product={p}
                      initialSaved={wishlistIds.includes(p.id)}
                      signedIn={signedIn}
                    />
                  </Reveal>
                ))}
              </div>
            </section>
          )}

          {totalPages > 1 && (
            <nav
              aria-label="Paginación del catálogo"
              className="mt-10 flex flex-wrap items-center justify-center gap-2"
            >
              <button
                type="button"
                onClick={() => goToPage(page - 1)}
                disabled={page <= 1}
                aria-label="Página anterior"
                className={`${control} disabled:cursor-not-allowed disabled:opacity-40`}
              >
                Anterior
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => goToPage(n)}
                  aria-current={n === page ? "page" : undefined}
                  className={`${control} min-w-10 px-2 text-center tabular-nums ${
                    n === page ? "border-primary bg-primary/5 text-primary" : ""
                  }`}
                >
                  {n}
                </button>
              ))}
              <button
                type="button"
                onClick={() => goToPage(page + 1)}
                disabled={page >= totalPages}
                aria-label="Página siguiente"
                className={`${control} disabled:cursor-not-allowed disabled:opacity-40`}
              >
                Siguiente
              </button>
            </nav>
          )}
        </>
      )}

      <p className="mt-10 text-center text-xs text-muted">
        ¿Buscás algo que no está?{" "}
        <a
          href={waHref}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-primary"
        >
          Escribinos por WhatsApp
        </a>{" "}
        y lo conseguimos.
      </p>
    </section>
  );
}

function Chip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <button
      onClick={onClear}
      className="flex items-center gap-1 rounded-full border border-primary/40 bg-primary/5 px-2.5 py-1 text-xs text-primary transition-colors hover:bg-primary/10"
    >
      {label}
      <X size={12} />
    </button>
  );
}
