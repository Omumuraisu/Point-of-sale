import {
    buildAddProductPayload,
    CUSTOM_OTHERS_CATEGORY,
    getSelectableAddProductCatalog,
    isCustomOthersCategory,
} from '../src/components/pos/addProductModel';
import type { CatalogCategory } from '../src/components/pos/catalogStore';

const riceCategory: CatalogCategory = {
    id: 'rice-id',
    name: 'Rice',
    displayOrder: 1,
    sections: [{
        id: 'rice-section',
        categoryId: 'rice-id',
        name: 'Rice',
        products: [{ id: 'rice-product', sectionId: 'rice-section', name: 'Dinorado', variant: '' }],
    }],
};

describe('Add Product category model', () => {
    test('adds Others only to the custom product catalog', () => {
        expect(getSelectableAddProductCatalog([riceCategory], false)).toEqual([riceCategory]);
        expect(getSelectableAddProductCatalog([riceCategory], true)).toEqual([
            riceCategory,
            CUSTOM_OTHERS_CATEGORY,
        ]);
    });

    test('does not duplicate a catalog-provided Others category', () => {
        const catalogOthers = { ...CUSTOM_OTHERS_CATEGORY, id: 'catalog-others' };
        const selectable = getSelectableAddProductCatalog([riceCategory, catalogOthers], true);

        expect(selectable).toEqual([riceCategory, catalogOthers]);
        expect(selectable.filter((category) => category.name === 'Others')).toHaveLength(1);
        expect(isCustomOthersCategory(catalogOthers)).toBe(false);
    });

    test('builds a custom Others payload without a catalog product ID', () => {
        const section = CUSTOM_OTHERS_CATEGORY.sections[0];
        expect(isCustomOthersCategory(CUSTOM_OTHERS_CATEGORY)).toBe(true);
        expect(buildAddProductPayload({
            category: CUSTOM_OTHERS_CATEGORY,
            section,
            name: 'Reusable Bag',
            variant: 'Large',
            pricePerUnit: 25,
            unit: 'pieces',
            custom: true,
        })).toStrictEqual({
            name: 'Reusable Bag',
            categoryId: 'others',
            categoryLabel: 'Others',
            mainCategory: 'Others',
            section: 'Others',
            variant: 'Large',
            pricePerUnit: 25,
            unit: 'pieces',
        });
    });

    test('preserves the catalog product ID for catalog products', () => {
        const section = riceCategory.sections[0];
        const product = section.products[0];
        expect(buildAddProductPayload({
            category: riceCategory,
            section,
            product,
            name: product.name,
            variant: product.variant,
            pricePerUnit: 60,
            unit: 'kg',
            custom: false,
        })).toMatchObject({ catalogProductId: 'rice-product' });
    });
});
