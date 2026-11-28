import type { ProductDTO } from "./types";

type VariantLike = {
  ml?: unknown;
  price?: unknown;
  stock?: unknown;
  visible?: boolean;
};

type ProductLike = {
  price?: unknown;
  stock?: unknown;
  variants?: VariantLike[] | null;
};

export function visibleVariants<T extends VariantLike>(variants?: T[] | null): T[] {
  return (variants ?? []).filter((v) => v.visible !== false);
}

export function displayPrice(product: ProductLike): number {
  const variants = visibleVariants(product.variants);
  return variants.length
    ? Math.min(...variants.map((v) => Number(v.price)))
    : Number(product.price);
}

export function stockUnits(product: ProductLike): number | null {
  const variants = visibleVariants(product.variants);
  if (variants.length) {
    return variants.reduce((sum, v) => sum + Math.max(0, Number(v.stock) || 0), 0);
  }
  return product.stock === null || product.stock === undefined
    ? null
    : Number(product.stock);
}

export function isSoldOut(product: ProductLike): boolean {
  const stock = stockUnits(product);
  return stock !== null && stock <= 0;
}

export function inventoryCostCup(product: {
  costCup?: unknown;
  stock?: unknown;
  variants?: { costCup?: unknown; stock: unknown }[] | null;
}): number {
  if (product.variants?.length) {
    return product.variants.reduce(
      (sum, v) => sum + Number(v.costCup ?? 0) * Number(v.stock ?? 0),
      0,
    );
  }
  return Number(product.costCup ?? 0) * Number(product.stock ?? 0);
}

export function toVariantDTO(v: {
  id: string;
  ml: number;
  price: unknown;
  costCup?: unknown;
  stock: number;
  visible?: boolean;
}) {
  return {
    id: v.id,
    ml: v.ml,
    price: Number(v.price),
    stock: v.stock,
    visible: v.visible !== false,
    ...("costCup" in v
      ? { costCup: v.costCup === null || v.costCup === undefined ? null : Number(v.costCup) }
      : {}),
  };
}

export function displayVariants(product: ProductDTO) {
  return visibleVariants(product.variants);
}
