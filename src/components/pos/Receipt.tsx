import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { CartItem } from '../../lib/types';
import { formatCheckoutOrderNumber, formatCurrency, formatTransactionDate } from '../../lib/utils';
import { useTheme, useThemedStyles } from '../../lib/theme';

interface ReceiptProps {
    cartItems?: CartItem[];
    onBack: () => void;
    onAddMore: () => void;
    onClearAll: () => void;
    onRemoveItem: (itemId: string) => void;
    onConfirm: () => void;
    isConfirming?: boolean;
    isStallOpen?: boolean;
    preparedAt: number;
}

const Receipt = ({ cartItems = [], onBack, onAddMore, onClearAll, onRemoveItem, onConfirm, isConfirming = false, isStallOpen = false, preparedAt }: ReceiptProps) => {
    const styles = useThemedStyles(baseStyles);
    const { colors } = useTheme();
    const insets = useSafeAreaInsets();
    const totalAmount = cartItems.reduce(
        (sum, item) => sum + (Number.isFinite(item?.total) ? item.total : 0),
        0,
    );

    return (
        <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
            <View style={styles.header}>
                <Pressable style={styles.backBtn} onPress={onBack}>
                    <Ionicons name="chevron-back" size={22} color="#ffffff" />
                </Pressable>

                <Text style={styles.headerTitle}>Receipt</Text>

                <Pressable style={[styles.clearBtn, !isStallOpen && styles.muted]} onPress={onClearAll} disabled={!isStallOpen}>
                    <Ionicons name="trash-outline" size={15} color={colors.danger} />
                    <Text style={styles.clearText}>Clear All</Text>
                </Pressable>
            </View>

            {!isStallOpen ? (
                <View style={styles.closedBanner}>
                    <Text style={styles.closedBannerText}>Open the stall before starting a sale.</Text>
                </View>
            ) : null}

            <View style={styles.card}>
                <Text style={styles.amountLabel}>Total Amount</Text>
                <Text style={styles.amountValue}>{formatCurrency(totalAmount)}</Text>

                <Text style={styles.sectionTitle}>Receipt Details</Text>

                <ScrollView
                    style={styles.itemsScroll}
                    contentContainerStyle={styles.itemsContent}
                    showsVerticalScrollIndicator={false}
                >
                    {cartItems.map((item) => (
                        <View key={item.id} style={styles.itemRow}>
                            <View style={styles.itemMain}>
                                <Text style={styles.itemName}>{item.name}</Text>
                                <Text style={styles.itemSub}>
                                    {formatCurrency(item.pricePerUnit)} per {item.unit}
                                </Text>
                            </View>
                            <View style={styles.itemRight}>
                                <Text style={styles.itemPrice}>{formatCurrency(item.total)}</Text>
                                <Pressable
                                    style={[styles.removeItemBtn, (!isStallOpen || isConfirming) && styles.muted]}
                                    onPress={() => onRemoveItem(item.id)}
                                    disabled={!isStallOpen || isConfirming}
                                    accessibilityRole="button"
                                    accessibilityLabel={`Remove ${item.name}`}
                                >
                                    <Ionicons name="trash-outline" size={16} color={colors.danger} />
                                    <Text style={styles.removeItemText}>Remove</Text>
                                </Pressable>
                            </View>
                        </View>
                    ))}

                    <Pressable style={[styles.addMoreRow, !isStallOpen && styles.muted]} onPress={onAddMore} disabled={!isStallOpen}>
                    <Ionicons name="add-circle" size={20} color={colors.icon} />
                        <Text style={styles.addMoreText}>Add More</Text>
                    </Pressable>
                </ScrollView>

                <View style={styles.cardFooter}>
                    <Text style={styles.orderText}>Order No. {formatCheckoutOrderNumber(preparedAt)}</Text>
                    <Text style={styles.orderText}>Prepared {formatTransactionDate(preparedAt)}</Text>
                </View>
            </View>

            <Pressable
                style={[
                    styles.confirmBtn,
                    (isConfirming || !isStallOpen || cartItems.length === 0) ? styles.confirmBtnDisabled : null,
                    { marginBottom: Math.max(insets.bottom, 10) + 10 },
                ]}
                onPress={onConfirm}
                disabled={isConfirming || !isStallOpen || cartItems.length === 0}
            >
                <Ionicons name="wallet" size={31} color="#ffffff" />
                <Text style={styles.confirmText}>{isConfirming ? 'Opening Payment...' : 'Confirm'}</Text>
            </Pressable>
        </SafeAreaView>
    );
};

export default Receipt;

const baseStyles = StyleSheet.create({
    screen: {
        flex: 1,
        backgroundColor: '#dfe2ec',
        paddingHorizontal: 20,
    },
    header: {
        minHeight: 62,
        flexDirection: 'row',
        justifyContent: 'center',
        alignItems: 'center',
        position: 'relative',
    },
    backBtn: {
        position: 'absolute',
        left: 0,
        width: 36,
        height: 36,
        borderRadius: 8,
        backgroundColor: '#2f58cc',
        alignItems: 'center',
        justifyContent: 'center',
    },
    headerTitle: {
        fontSize: 38 / 2,
        fontWeight: '800',
        color: '#0f1118',
    },
    clearBtn: {
        position: 'absolute',
        right: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
    },
    clearText: {
        fontSize: 17,
        fontWeight: '700',
        color: '#d85647',
    },
    card: {
        flex: 1,
        marginTop: 6,
        borderRadius: 22,
        borderWidth: 1,
        borderColor: '#b4b8c3',
        backgroundColor: '#f4f4f5',
        paddingHorizontal: 18,
        paddingTop: 24,
        paddingBottom: 14,
    },
    closedBanner: {
        borderRadius: 10,
        borderWidth: 1,
        borderColor: '#e2a39e',
        backgroundColor: '#fde8e6',
        padding: 10,
        marginBottom: 10,
    },
    closedBannerText: {
        color: '#8f302a',
        fontSize: 13,
        fontWeight: '700',
        textAlign: 'center',
    },
    muted: {
        opacity: 0.45,
    },
    amountLabel: {
        textAlign: 'center',
        fontSize: 44 / 2,
        fontWeight: '700',
        color: '#8a8d94',
    },
    amountValue: {
        marginTop: 6,
        textAlign: 'center',
        fontSize: 68 / 2,
        fontWeight: '800',
        color: '#2448a4',
    },
    sectionTitle: {
        marginTop: 16,
        fontSize: 40 / 2,
        fontWeight: '700',
        color: '#111219',
    },
    itemsScroll: {
        marginTop: 8,
        flex: 1,
    },
    itemsContent: {
        paddingBottom: 8,
    },
    itemRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        paddingVertical: 10,
        borderBottomWidth: 1,
        borderBottomColor: '#ceced2',
    },
    itemMain: {
        flex: 1,
        paddingRight: 8,
    },
    itemName: {
        fontSize: 34 / 2,
        fontWeight: '700',
        color: '#111219',
    },
    itemSub: {
        marginTop: 2,
        fontSize: 30 / 2,
        fontWeight: '600',
        color: '#80838a',
    },
    itemRight: {
        alignItems: 'flex-end',
        gap: 8,
    },
    itemPrice: {
        fontSize: 33 / 2,
        fontWeight: '800',
        color: '#12131a',
    },
    removeItemBtn: {
        minHeight: 30,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: '#e2a39e',
        backgroundColor: '#fde8e6',
        paddingHorizontal: 8,
        paddingVertical: 4,
    },
    removeItemText: {
        fontSize: 13,
        fontWeight: '700',
        color: '#b3261e',
    },
    addMoreRow: {
        marginTop: 12,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    addMoreText: {
        fontSize: 40 / 2,
        fontWeight: '700',
        color: '#14151b',
    },
    cardFooter: {
        borderTopWidth: 1,
        borderTopColor: '#d0d2d7',
        marginTop: 8,
        paddingTop: 10,
        alignItems: 'center',
    },
    orderText: {
        fontSize: 15,
        fontWeight: '700',
        color: '#c1c1c5',
    },
    confirmBtn: {
        marginTop: 18,
        height: 102,
        borderRadius: 22,
        backgroundColor: '#70d976',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        shadowColor: '#000000',
        shadowOpacity: 0.15,
        shadowOffset: { width: 0, height: 3 },
        shadowRadius: 4,
        elevation: 4,
    },
    confirmBtnDisabled: {
        opacity: 0.65,
    },
    confirmText: {
        fontSize: 70 / 2,
        fontWeight: '800',
        color: '#ffffff',
    },
});
