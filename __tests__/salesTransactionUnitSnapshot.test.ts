import fs from 'fs';
import path from 'path';

const migrationSource = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261028020000_sales_transaction_piece_unit.sql'),
    'utf8',
);

describe('sales transaction unit snapshots', () => {
    test('accepts the database and app representations of piece units', () => {
        expect(migrationSource).toContain('drop constraint if exists sales_transaction_unit_snapshot_check');
        expect(migrationSource).toContain('add constraint sales_transaction_unit_snapshot_check check');
        expect(migrationSource).toContain("'piece', 'pieces', 'kg', 'g', 'mg', 'l', 'ml'");
    });

    test('continues requiring quantity and unit snapshots as a valid pair', () => {
        expect(migrationSource).toContain('(sold_quantity is null and sold_unit is null)');
        expect(migrationSource).toContain('sold_quantity > 0');
        expect(migrationSource).toContain("sold_quantity < 'Infinity'::numeric");
        expect(migrationSource).toContain('sold_unit is not null');
        expect(migrationSource).toContain('lower(btrim(sold_unit))');
        expect(migrationSource).toContain(') not valid;');
    });
});
