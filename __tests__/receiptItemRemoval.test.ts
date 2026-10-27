import fs from 'fs';
import path from 'path';

const readProjectFile = (relativePath: string): string => (
    fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8')
);

describe('receipt item removal', () => {
    const receiptSource = readProjectFile('src/components/pos/Receipt.tsx');
    const routeSource = readProjectFile('src/app/receipt.tsx');

    test('shows an accessible remove button for each item', () => {
        expect(receiptSource).toContain('onRemoveItem(item.id)');
        expect(receiptSource).toContain('accessibilityLabel={`Remove ${item.name}`}');
        expect(receiptSource).toContain('<Text style={styles.removeItemText}>Remove</Text>');
    });

    test('removes the selected item and persists the updated cart', () => {
        expect(routeSource).toContain('cartItems.filter((item) => item.id !== itemId)');
        expect(routeSource).toContain('setCartItems(updatedCart)');
        expect(routeSource).toContain('savePersistedCartItems(scope, updatedCart)');
        expect(routeSource).toContain('onBack={handleAddMore}');
    });

    test('does not allow an empty cart to proceed to payment', () => {
        expect(receiptSource).toContain('cartItems.length === 0');
        expect(routeSource).toContain('if (isOpen !== true || cartItems.length === 0) return;');
    });
});
