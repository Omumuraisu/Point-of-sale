import fs from 'fs';
import path from 'path';

const readProjectFile = (relativePath: string): string => (
    fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8')
);

describe('previous product price history', () => {
    const detailSource = readProjectFile('src/components/pos/TransactionDetail.tsx');
    const migrationSource = readProjectFile('supabase/migrations/20261028000000_previous_product_prices.sql');
    const productStoreSource = readProjectFile('src/components/pos/productsStore.ts');

    test('transaction details show the historical price only when a snapshot exists', () => {
        expect(detailSource).toContain('item.previousPricePerUnit && item.previousUnit');
        expect(detailSource).toContain('Previous price: {formatCurrency(item.previousPricePerUnit)} per {item.previousUnit}');
    });

    test('catalog synchronization sends offline history through compatibility RPCs', () => {
        expect(productStoreSource).toContain("'update_catalog_listing_with_history'");
        expect(productStoreSource).toContain("'create_catalog_listing_with_history'");
        expect(productStoreSource).toContain('p_previous_price: product.previousPricePerUnit ?? null');
    });

    test('migration persists catalog and transaction snapshots without rewriting totals', () => {
        expect(migrationSource).toContain('previous_price_per_unit numeric');
        expect(migrationSource).toContain('previous_unit_price_php numeric');
        expect(migrationSource).toContain('previous_unit_price_php, previous_sold_unit');
        expect(migrationSource).toContain('sum(r.quantity_sold_kg * r.unit_price_php)');
    });
});
