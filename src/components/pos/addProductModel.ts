import type { CatalogCategory, CatalogProduct, CatalogSection } from './catalogStore';
import type { ProductUnit } from './productsStore';

export interface AddProductPayload {
    name: string;
    categoryId: string;
    categoryLabel: string;
    mainCategory: string;
    section: string;
    variant: string;
    catalogProductId?: string;
    pricePerUnit: number;
    unit: ProductUnit;
}

const OTHERS_ID = 'others';
const OTHERS_LABEL = 'Others';

const customOthersSection: CatalogSection = {
    id: OTHERS_ID,
    categoryId: OTHERS_ID,
    name: OTHERS_LABEL,
    products: [],
};

export const CUSTOM_OTHERS_CATEGORY: CatalogCategory = {
    id: OTHERS_ID,
    name: OTHERS_LABEL,
    displayOrder: Number.MAX_SAFE_INTEGER,
    sections: [customOthersSection],
};

export const getSelectableAddProductCatalog = (
    catalog: CatalogCategory[],
    custom: boolean,
): CatalogCategory[] => {
    if (!custom || catalog.some((category) => category.name.trim().toLowerCase() === OTHERS_ID)) {
        return catalog;
    }

    return [...catalog, CUSTOM_OTHERS_CATEGORY];
};

export const isCustomOthersCategory = (
    category: CatalogCategory | undefined,
): boolean => category === CUSTOM_OTHERS_CATEGORY;

export const buildAddProductPayload = ({
    category,
    section,
    product,
    name,
    variant,
    pricePerUnit,
    unit,
    custom,
}: {
    category: CatalogCategory;
    section: CatalogSection;
    product?: CatalogProduct;
    name: string;
    variant: string;
    pricePerUnit: number;
    unit: ProductUnit;
    custom: boolean;
}): AddProductPayload => ({
    name,
    categoryId: category.id,
    categoryLabel: category.name,
    mainCategory: category.name,
    section: section.name,
    variant,
    ...(!custom && product ? { catalogProductId: product.id } : {}),
    pricePerUnit,
    unit,
});
