"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
import {
  catalogQueryString,
  type CatalogAvailability,
  type CatalogParams,
} from "@/lib/catalog-query";

type Sort = "new" | "price-asc" | "price-desc" | "name";

type LoadMoreState = CatalogAvailability | null;

function apiQueryString(p: CatalogParams, availability: CatalogAvailability): string {
  const base = catalogQueryString(p);
  return base ? `${base}&availability=${availability}` : `availability=${availability}`;
}

async function fetchCatalog(
  p: CatalogParams,
  availability: CatalogAvailability,
  signal: AbortSignal,
): Promise<{ products: ProductDTO[]; total: number }> {
  const res = await fetch(`/api/products?${apiQueryString(p, availability)}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return {
    products: Array.isArray(data.products) ? data.products : [],
    total: Number(data.total ?? 0),
  };
}

function mergeProducts(current: ProductDTO[], incoming: ProductDTO[]): ProductDTO[] {
  const seen = new Set(current.map((p) => p.id));
  return [...current, ...incoming.filter((p) => !seen.has(p.id))];
}

function formatShowing(text: string, shown: number, total: number): string {
  return text.replace("{shown}", String(shown)).replace("{total}", String(total));
}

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
  initialComingSoon,
  comingTotal,
}: {
  initialProducts: ProductDTO[];
  categories: string[];
  wishlistIds: string[];
  signedIn: boolean;
  title?: string;
  intro?: string;
  initialParams: CatalogParams;
  initialTotal: number;
  initialComingSoon: ProductDTO[];
  comingTotal: number;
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
  const [comingPage, setComingPage] = useState(initialParams.comingPage);

  const [products, setProducts] = useState<ProductDTO[]>(initialProducts);
  const [total, setTotal] = useState(initialTotal);
  const [comingSoon, setComingSoon] = useState<ProductDTO[]>(initialComingSoon);
  const [comingSoonTotal, setComingSoonTotal] = useState(comingTotal);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState<LoadMoreState>(null);
  const [showFilters, setShowFilters] = useState(false);
  const moreControllers = useRef<Record<CatalogAvailability, AbortController | null>>({
    "in-stock": null,
    "coming-soon": null,
  });

  const [categories, setCategories] = useState<string[]>(initialCategories);
  const [brands, setBrands] = useState<string[]>(() =>
    [...new Set([...initialProducts, ...initialComingSoon].map((p) => p.brand))].sort(),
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

  const buildParams = useCallback(
    (overrides: Partial<CatalogParams> = {}): CatalogParams => ({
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
      comingPage,
      ...overrides,
    }),
    [query, category, brand, inStock, occasion, gender, min, max, sort, page, comingPage],
  );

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
  ]);
  const previousFilters = useRef<string | null>(null);

  const resetPages = () => {
    setPage(1);
    setComingPage(1);
  };

  useEffect(() => {
    const previous = previousFilters.current;
    previousFilters.current = filterKey;
    if (previous === null || previous === filterKey) return;

    Object.values(moreControllers.current).forEach((controller) => controller?.abort());
    setLoadingMore(null);

    const controller = new AbortController();
    const base = buildParams({ page: 1, comingPage: 1 });
    const qs = catalogQueryString(base);
    router.replace(qs ? `/?${qs}` : "/", { scroll: false });
    setLoading(true);

    const requests = [
      fetchCatalog(base, "in-stock", controller.signal).then((data) => {
        setProducts(data.products);
        setTotal(data.total);
        setBrands((prev) =>
          [...new Set([...prev, ...data.products.map((p) => p.brand)])].sort(),
        );
      }),
    ];
    if (!base.inStock) {
      requests.push(
        fetchCatalog(base, "coming-soon", controller.signal).then((data) => {
          setComingSoon(data.products);
          setComingSoonTotal(data.total);
          setBrands((prev) =>
            [...new Set([...prev, ...data.products.map((p) => p.brand)])].sort(),
          );
        }),
      );
    }

    Promise.all(requests)
      .catch((e) => {
        if ((e as Error).name !== "AbortError") {
          setProducts([]);
          setTotal(0);
          setComingSoon([]);
          setComingSoonTotal(0);
        }
      })
      .finally(() => setLoading(false));

    return () => controller.abort();
  }, [filterKey, router, buildParams]);

  useEffect(
    () => () => {
      Object.values(moreControllers.current).forEach((controller) => controller?.abort());
    },
    [],
  );

  const loadMore = async (availability: CatalogAvailability) => {
    if (loading || loadingMore) return;
    const currentPage = availability === "in-stock" ? page : comingPage;
    const nextPage = currentPage + 1;
    const params = buildParams(
      availability === "in-stock" ? { page: nextPage } : { comingPage: nextPage },
    );

    moreControllers.current[availability]?.abort();
    const controller = new AbortController();
    moreControllers.current[availability] = controller;
    setLoadingMore(availability);

    try {
      const data = await fetchCatalog(params, availability, controller.signal);
      if (availability === "in-stock") {
        setProducts((prev) => mergeProducts(prev, data.products));
        setTotal(data.total);
        setPage(nextPage);
      } else {
        setComingSoon((prev) => mergeProducts(prev, data.products));
        setComingSoonTotal(data.total);
        setComingPage(nextPage);
      }
      setBrands((prev) =>
        [...new Set([...prev, ...data.products.map((p) => p.brand)])].sort(),
      );
      const qs = catalogQueryString(params);
      router.replace(qs ? `/?${qs}` : "/", { scroll: false });
    } catch (e) {
      if ((e as Error).name !== "AbortError" && availability === "in-stock") {
        setTotal(products.length);
      }
    } finally {
      if (moreControllers.current[availability] === controller) {
        moreControllers.current[availability] = null;
      }
      setLoadingMore(null);
    }
  };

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
    resetPages();
  };

  const filtered = activeFilters > 0 || query.trim().length > 0;

  const control =
    "rounded-control border border-line bg-surface px-3 py-2.5 text-sm text-ink transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

  const filterPanel = (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className="block">
        <span className="text-xs uppercase tracking-[0.1em] text-muted">{t.filterCategory}</span>
        <select
          value={category}
          onChange={(e) => {
            setCategory(e.target.value);
            resetPages();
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
            resetPages();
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
            resetPages();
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
            resetPages();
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
              resetPages();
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
              resetPages();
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
            resetPages();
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
            resetPages();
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
                resetPages();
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
                resetPages();
              }}
            />
          )}
          {brand !== "all" && (
            <Chip
              label={brand}
              onClear={() => {
                setBrand("all");
                resetPages();
              }}
            />
          )}
          {gender !== "all" && (
            <Chip
              label={gender === "MUJER" ? t.genderWoman : gender === "HOMBRE" ? t.genderMan : t.genderUnisex}
              onClear={() => {
                setGender("all");
                resetPages();
              }}
            />
          )}
          {inStock && (
            <Chip
              label={t.filterInStockChip}
              onClear={() => {
                setInStock(false);
                resetPages();
              }}
            />
          )}
          {(min.trim() || max.trim()) && (
            <Chip
              label={`${min || "0"} – ${max || "∞"}`}
              onClear={() => {
                setMin("");
                setMax("");
                resetPages();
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

      {loading && products.length === 0 ? (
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
        comingSoon.length > 0 ? (
          <div className="mt-10 rounded-card border border-dashed border-line px-6 py-10 text-center">
            <p className="font-display text-h3 text-ink">{t.emptySearchTitle}</p>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
              Ahora mismo no hay unidades de lo que buscás. Mirá abajo lo que está por
              llegar, o escribinos por WhatsApp y te avisamos.
            </p>
          </div>
        ) : filtered ? (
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
          <p className="mt-6 text-xs text-muted">
            {formatShowing(t.catalogShowing, products.length, total)}
          </p>
          <div className="mt-4 grid grid-cols-1 gap-x-10 gap-y-14 sm:grid-cols-2 lg:grid-cols-3">
            {products.map((p) => (
              <div key={p.id} className="h-full">
                <ProductCard
                  product={p}
                  initialSaved={wishlistIds.includes(p.id)}
                  signedIn={signedIn}
                />
              </div>
            ))}
          </div>
          {products.length < total && (
            <div className="mt-10 flex justify-center">
              <button
                type="button"
                onClick={() => loadMore("in-stock")}
                disabled={loading || loadingMore !== null}
                className={`${control} disabled:cursor-not-allowed disabled:opacity-50`}
              >
                {loadingMore === "in-stock" ? t.catalogLoading : t.catalogLoadMore}
              </button>
            </div>
          )}

          {!inStock && comingSoon.length > 0 && (
            <section aria-labelledby="proximamente" className="mt-20 border-t border-line pt-12">
              <h3 id="proximamente" className="text-h2 text-ink">
                {t.comingSoonTitle}
              </h3>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
                {t.comingSoonIntro}
              </p>
              <p className="mt-4 text-xs text-muted">
                {formatShowing(t.catalogShowing, comingSoon.length, comingSoonTotal)}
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
              {comingSoon.length < comingSoonTotal && (
                <div className="mt-10 flex justify-center">
                  <button
                    type="button"
                    onClick={() => loadMore("coming-soon")}
                    disabled={loading || loadingMore !== null}
                    className={`${control} disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    {loadingMore === "coming-soon" ? t.catalogLoading : t.comingSoonLoadMore}
                  </button>
                </div>
              )}
            </section>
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
