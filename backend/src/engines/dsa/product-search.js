export function searchProducts(products, filters) {
  const sku = filters.sku;
  const name = filters.name?.toLowerCase();
  const category = filters.category?.toLowerCase();

  return products.filter((product) => {
    if (sku !== undefined && product.sku !== sku) {
      return false;
    }
    if (name !== undefined && !product.name.toLowerCase().includes(name)) {
      return false;
    }
    if (
      category !== undefined &&
      product.category?.toLowerCase() !== category
    ) {
      return false;
    }
    return true;
  });
}
