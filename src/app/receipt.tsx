import { useCallback, useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { clearPersistedCartItems, savePersistedCartItems } from '../components/pos/cartStore';
import Receipt from '../components/pos/Receipt';
import { parseCart } from '../lib/utils';
import { useAuthSession } from '../lib/authSession';
import { useBusinessOperatingStatus } from '../lib/businessOperatingStatus';

const ReceiptRoute = () => {
    const router = useRouter();
    const { currentUser } = useAuthSession();
    const { isOpen } = useBusinessOperatingStatus();
    const scope = currentUser?.stallNumber && currentUser.businessId
        ? { accountId: currentUser.accountId, businessId: currentUser.businessId, stallNumber: currentUser.stallNumber }
        : null;
    const { cart } = useLocalSearchParams();
    const [cartItems, setCartItems] = useState(() => parseCart(typeof cart === 'string' ? cart : ''));
    const isConfirmingRef = useRef(false);
    const preparedAtRef = useRef(Date.now());
    const [isConfirming, setIsConfirming] = useState(false);

    useFocusEffect(
        useCallback(() => {
            isConfirmingRef.current = false;
            setIsConfirming(false);
        }, []),
    );

    const handleClearAll = async () => {
        if (isOpen !== true) return;
        if (scope) await clearPersistedCartItems(scope);

        router.replace({
            pathname: '/(tabs)/pos',
            params: {
                cart: JSON.stringify([]),
                updatedAt: Date.now().toString(),
            },
        });
    };

    const handleAddMore = async () => {
        if (isOpen !== true) return;
        if (scope) await savePersistedCartItems(scope, cartItems);

        router.replace({
            pathname: '/(tabs)/pos',
            params: {
                cart: JSON.stringify(cartItems),
                updatedAt: Date.now().toString(),
            },
        });
    };

    const handleRemoveItem = async (itemId: string) => {
        if (isOpen !== true || isConfirmingRef.current) return;

        const updatedCart = cartItems.filter((item) => item.id !== itemId);
        if (updatedCart.length === cartItems.length) return;

        setCartItems(updatedCart);
        if (scope) await savePersistedCartItems(scope, updatedCart);
    };

    const handleConfirm = () => {
        if (isOpen !== true || cartItems.length === 0) return;
        if (isConfirmingRef.current) {
            return;
        }

        isConfirmingRef.current = true;
        setIsConfirming(true);

        router.push({
            pathname: '/payment',
            params: {
                cart: JSON.stringify(cartItems),
                preparedAt: preparedAtRef.current.toString(),
                updatedAt: Date.now().toString(),
            },
        });
    };

    return (
        <Receipt
            cartItems={cartItems}
            onBack={handleAddMore}
            onAddMore={handleAddMore}
            onClearAll={handleClearAll}
            onRemoveItem={handleRemoveItem}
            onConfirm={handleConfirm}
            isConfirming={isConfirming}
            isStallOpen={isOpen === true}
            preparedAt={preparedAtRef.current}
        />
    );
};

export default ReceiptRoute;
