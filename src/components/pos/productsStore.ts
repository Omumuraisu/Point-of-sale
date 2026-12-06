import AsyncStorage from '@react-native-async-storage/async-storage';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';
import { CategoryType, OfflineScope } from '../../lib/types';
import { normalizeCategoryLabel } from './data';
import { flattenCatalog, loadProductCatalog } from './catalogStore';
import { debugError, debugLog, debugWarn } from '../../lib/debugLogging';
import { buildListingCategories, filterProductsByCategoryLabel } from './productSearch';

const LEGACY_PRODUCTS_KEY = '@pos/products';
const LEGACY_PRODUCTS_FALLBACK_KEY = 'pos-products';
const LEGACY_MIGRATION_KEY = '@pos/products-migrated:v2';

export type ProductUnit = 'pieces' | 'kg' | 'g' | 'mg' | 'L' | 'mL';
export const PRODUCT_UNITS: ProductUnit[] = ['pieces', 'kg', 'g', 'mg', 'L', 'mL'];
export const isProductUnit = (value: unknown): value is ProductUnit =>
    typeof value === 'string' && PRODUCT_UNITS.includes(value as ProductUnit);
export const normalizeProductUnit = (value: unknown): ProductUnit | null => {
    if (typeof value !== 'string') return null;
    switch (value.trim().toLowerCase()) {
        case 'piece':
        case 'pieces': return 'pieces';
        case 'kg': return 'kg';
        case 'g': return 'g';
        case 'mg': return 'mg';
        case 'l': return 'L';
        case 'ml': return 'mL';
        default: return null;
    }
};

export type ProductScope = OfflineScope;
export type ProductSyncState = 'pending' | 'synced' | 'error';
export type ProductPendingAction = 'create' | 'update' | 'archive';

export interface SavedProductRecord {
    id: string;
    accountId: number;
    businessId: number;
    stallNumber: string;
    name: string;
    categoryId: string;
    categoryLabel: string;
    mainCategory: string;
    section: string;
    variant: string;
    pricePerUnit: number;
    unit: ProductUnit;
    previousPricePerUnit?: number;
    previousUnit?: ProductUnit;
    createdAt: number;
    updatedAt: number;
    catalogProductId?: string;
    archivedAt?: number;
    syncState: ProductSyncState;
    pendingAction?: ProductPendingAction;
    syncError?: string;
}

export interface ProductMutationResult {
    product: SavedProductRecord | null;
    localSaved: boolean;
    synced: boolean;
    syncState: ProductSyncState;
    pendingAction?: ProductPendingAction;
    error?: string;
}

export interface ProductSyncSummary {
    attempted: number;
    synced: number;
    failed: number;
    pending: number;
    error?: string;
}

export type ProductCatalogItem = SavedProductRecord;

export interface SaveProductInput {
    name: string;
    categoryId: string;
    categoryLabel: string;
    mainCategory: string;
    section: string;
    variant?: string;
    catalogProductId?: string;
    pricePerUnit: number;
    unit: ProductUnit;
}

interface ProductsListRow {
    id: string; stall_number: string; name: string; category_id: string; category_label: string;
    price_per_unit: number; unit: string; created_at_ms: number; updated_at_ms: number | null;
    previous_price_per_unit?: number | null; previous_unit?: string | null;
    catalog_product_id: string | null; archived_at?: string | null;
    main_category?: string | null; section_name?: string | null; catalog_variant?: string | null;
}

const scopedKey = ({ accountId, businessId, stallNumber }: ProductScope) => `@pos/products:v3:${accountId}:${businessId}:${stallNumber}`;
const scopedFallbackKey = ({ accountId, businessId, stallNumber }: ProductScope) => `pos-products:v3:${accountId}:${businessId}:${stallNumber}`;
const aliasesKey = ({ accountId, businessId, stallNumber }: ProductScope) => `@pos/product-aliases:v3:${accountId}:${businessId}:${stallNumber}`;
const legacyScopedKey = ({ accountId, stallNumber }: ProductScope) => `@pos/products:v2:${accountId}:${stallNumber}`;
const legacyAliasesKey = ({ accountId, stallNumber }: ProductScope) => `@pos/product-aliases:v2:${accountId}:${stallNumber}`;
const scopedMigrationKey = (scope: ProductScope) => `@pos/products-migrated:v3:${scope.accountId}:${scope.businessId}:${scope.stallNumber}`;
const identity = (product: Pick<SavedProductRecord, 'catalogProductId' | 'mainCategory' | 'section' | 'name' | 'variant'>) =>
    product.catalogProductId ?? [product.mainCategory, product.section, product.name, product.variant]
        .map((value) => normalizeCategoryLabel(value).toLowerCase()).join('::');
const newListingId = () => `pos-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
const productSyncListeners = new Set<() => void>();
const emitProductSyncChange = () => productSyncListeners.forEach((listener) => listener());

export const subscribeToProductSyncChanges = (listener: () => void) => {
    productSyncListeners.add(listener);
    return () => { productSyncListeners.delete(listener); };
};

const isSavedProduct = (value: unknown): value is SavedProductRecord => {
    if (!value || typeof value !== 'object') return false;
    const row = value as Partial<SavedProductRecord>;
    const hasValidPreviousPrice = row.previousPricePerUnit === undefined
        ? row.previousUnit === undefined
        : typeof row.previousPricePerUnit === 'number'
            && Number.isFinite(row.previousPricePerUnit)
            && row.previousPricePerUnit > 0
            && isProductUnit(row.previousUnit);
    return typeof row.id === 'string' && typeof row.accountId === 'number'
        && typeof row.businessId === 'number' && typeof row.stallNumber === 'string' && typeof row.name === 'string'
        && typeof row.categoryId === 'string' && typeof row.categoryLabel === 'string'
        && typeof row.mainCategory === 'string' && typeof row.section === 'string'
        && typeof row.variant === 'string' && typeof row.pricePerUnit === 'number'
        && Number.isFinite(row.pricePerUnit) && isProductUnit(row.unit)
        && hasValidPreviousPrice
        && typeof row.createdAt === 'number' && typeof row.updatedAt === 'number'
        && ['pending', 'synced', 'error'].includes(row.syncState ?? '');
};

const persist = async (scope: ProductScope, products: SavedProductRecord[]) => {
    const scoped = products.filter((item) => item.accountId === scope.accountId
        && item.businessId === scope.businessId && item.stallNumber === scope.stallNumber);
    const queued = scoped.filter((item) => item.syncState !== 'synced');
    const synced = scoped.filter((item) => item.syncState === 'synced');
    const serialized = JSON.stringify([...queued, ...synced]);
    try {
        await AsyncStorage.setItem(scopedKey(scope), serialized);
    } catch (error) {
        debugWarn('product-sync', 'primary product save failed; trying fallback', { error });
        await AsyncStorage.setItem(scopedFallbackKey(scope), serialized);
    }
};

const persistSafely = async (scope: ProductScope, products: SavedProductRecord[]): Promise<boolean> => {
    try {
        await persist(scope, products);
        return true;
    } catch (error) {
        debugError('product-sync', 'unable to persist product queue', { error, stallNumber: scope.stallNumber });
        return false;
    }
};

const migrateScopedProducts = async (scope: ProductScope) => {
    if (await AsyncStorage.getItem(scopedMigrationKey(scope))) return;
    const raw = await AsyncStorage.getItem(legacyScopedKey(scope));
    const current = await AsyncStorage.getItem(scopedKey(scope)) ?? await AsyncStorage.getItem(scopedFallbackKey(scope));
    if (raw && !current) {
        try {
            const parsed = JSON.parse(raw) as Array<Partial<SavedProductRecord>>;
            if (Array.isArray(parsed)) {
                const migrated = parsed
                    .filter((item) => item.accountId === scope.accountId && item.stallNumber === scope.stallNumber)
                    .map((item) => ({ ...item, businessId: scope.businessId }))
                    .filter(isSavedProduct);
                if (migrated.length > 0) await persist(scope, migrated);
            }
        } catch { /* Retain malformed and ambiguous legacy data untouched. */ }
    }
    const legacyAliases = await AsyncStorage.getItem(legacyAliasesKey(scope));
    if (legacyAliases && !(await AsyncStorage.getItem(aliasesKey(scope)))) {
        await AsyncStorage.setItem(aliasesKey(scope), legacyAliases);
    }
    await AsyncStorage.setItem(scopedMigrationKey(scope), 'complete');
};

export const loadSavedProducts = async (scope: ProductScope): Promise<SavedProductRecord[]> => {
    try {
        await migrateScopedProducts(scope);
        const raw = await AsyncStorage.getItem(scopedKey(scope))
            ?? await AsyncStorage.getItem(scopedFallbackKey(scope));
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(isSavedProduct).filter((item) => (
            item.accountId === scope.accountId && item.businessId === scope.businessId
            && item.stallNumber === scope.stallNumber
        )) : [];
    } catch { return []; }
};

const catalogDetails = async (catalogProductId?: string) => {
    if (!catalogProductId) return undefined;
    return flattenCatalog(await loadProductCatalog()).find(({ product }) => product.id === catalogProductId);
};

const fromRemote = async (scope: ProductScope, row: ProductsListRow): Promise<SavedProductRecord | null> => {
    const unit = normalizeProductUnit(row.unit);
    if (!unit) {
        debugError('product-sync', 'remote product has unsupported unit', {
            listingId: row.id,
            stallNumber: row.stall_number,
            receivedUnit: row.unit,
        });
        return null;
    }
    const previousPricePerUnit = Number(row.previous_price_per_unit);
    const previousUnit = normalizeProductUnit(row.previous_unit) ?? undefined;
    const details = await catalogDetails(row.catalog_product_id ?? undefined);
    return {
        id: row.id, accountId: scope.accountId, businessId: scope.businessId, stallNumber: row.stall_number, name: row.name,
        categoryId: row.category_id, categoryLabel: row.category_label,
        mainCategory: row.main_category ?? details?.category.name ?? row.category_label,
        section: row.section_name ?? details?.section.name ?? '',
        variant: row.catalog_variant ?? details?.product.variant ?? '',
        pricePerUnit: Number(row.price_per_unit), unit,
        ...(Number.isFinite(previousPricePerUnit) && previousPricePerUnit > 0 && previousUnit
            ? { previousPricePerUnit, previousUnit }
            : {}),
        createdAt: Number(row.created_at_ms), updatedAt: Number(row.updated_at_ms ?? row.created_at_ms),
        catalogProductId: row.catalog_product_id ?? undefined,
        archivedAt: row.archived_at ? new Date(row.archived_at).getTime() : undefined,
        syncState: 'synced',
    };
};

const mergeByIdentity = (remote: SavedProductRecord[], local: SavedProductRecord[]) => {
    const merged = new Map(remote.map((item) => [identity(item), item]));
    local.forEach((item) => {
        const key = identity(item);
        const current = merged.get(key);
        if (!current || item.syncState !== 'synced' || item.updatedAt >= current.updatedAt) merged.set(key, item);
    });
    return Array.from(merged.values()).sort((a, b) => b.updatedAt - a.updatedAt);
};

export const migrateLegacyProducts = async (scope: ProductScope) => {
    const marker = `${LEGACY_MIGRATION_KEY}:${scope.accountId}:${scope.businessId}:${scope.stallNumber}`;
    if (await AsyncStorage.getItem(marker)) return;
    const raw = await AsyncStorage.getItem(LEGACY_PRODUCTS_KEY) ?? await AsyncStorage.getItem(LEGACY_PRODUCTS_FALLBACK_KEY);
    if (raw) {
        try {
            const old = JSON.parse(raw) as Array<Record<string, unknown>>;
            const migrated = old.filter((item) => typeof item.id === 'string' && typeof item.name === 'string'
                && item.accountId === scope.accountId && item.businessId === scope.businessId
                && item.stallNumber === scope.stallNumber)
                .map((item): SavedProductRecord => ({
                    id: String(item.id), accountId: scope.accountId, businessId: scope.businessId, stallNumber: scope.stallNumber,
                    name: String(item.name), categoryId: String(item.categoryId ?? ''),
                    categoryLabel: String(item.categoryLabel ?? 'General'), mainCategory: String(item.categoryLabel ?? 'General'),
                    section: String(item.categoryLabel ?? 'General'), variant: '',
                    pricePerUnit: Number(item.pricePerUnit) || 0,
                    unit: isProductUnit(item.unit) ? item.unit : 'pieces',
                    createdAt: Number(item.createdAt) || Date.now(), updatedAt: Number(item.createdAt) || Date.now(),
                    syncState: 'pending', pendingAction: 'create',
                }));
            await persist(scope, migrated);
        } catch { /* Ignore malformed legacy storage. */ }
    }
    await AsyncStorage.setItem(marker, 'complete');
};

export const loadCachedScopedProducts = async (scope: ProductScope): Promise<SavedProductRecord[]> => {
    await migrateLegacyProducts(scope);
    return (await loadSavedProducts(scope)).filter((item) => !item.archivedAt);
};

export const loadScopedProducts = async (scope: ProductScope): Promise<SavedProductRecord[]> => {
    const startedAt = Date.now();
    const local = await loadCachedScopedProducts(scope);
    if (!isSupabaseConfigured || !supabase) {
        debugWarn('product-sync', 'product load using local cache', {
            stallNumber: scope.stallNumber, localCount: local.length, reason: 'Supabase is not configured.',
        });
        return local.filter((item) => !item.archivedAt);
    }
    const { data, error } = await supabase.rpc('get_catalog_listings', { p_stall_number: scope.stallNumber });
    if (error) {
        debugError('product-sync', 'remote product load failed', {
            stallNumber: scope.stallNumber, localCount: local.length, message: error.message,
            durationMs: Date.now() - startedAt,
        });
        return local.filter((item) => !item.archivedAt);
    }
    const remote = (await Promise.all(((data ?? []) as ProductsListRow[]).map((row) => fromRemote(scope, row))))
        .filter((item): item is SavedProductRecord => Boolean(item));
    const merged = mergeByIdentity(remote, local.filter((item) => item.syncState !== 'synced'));
    await persist(scope, merged);
    debugLog('product-sync', 'products loaded and merged', {
        stallNumber: scope.stallNumber, localCount: local.length, remoteCount: remote.length,
        mergedCount: merged.length, durationMs: Date.now() - startedAt,
    });
    return merged.filter((item) => !item.archivedAt);
};

const applyRpcResult = async (scope: ProductScope, localId: string, data: ProductsListRow): Promise<SavedProductRecord | null> => {
    const products = await loadSavedProducts(scope);
    const source = products.find((item) => item.id === localId);
    const remote = await fromRemote(scope, data);
    if (!remote) return null;
    const resolved = { ...remote, mainCategory: source?.mainCategory ?? remote.mainCategory,
        section: source?.section ?? remote.section, variant: source?.variant ?? remote.variant };
    const next = products.filter((item) => item.id !== localId && item.id !== resolved.id && identity(item) !== identity(resolved));
    next.unshift(resolved);
    await persist(scope, next);
    if (localId !== resolved.id) {
        const aliases = await getListingIdAliases(scope);
        aliases[localId] = resolved.id;
        await AsyncStorage.setItem(aliasesKey(scope), JSON.stringify(aliases));
    }
    return resolved;
};

export const getListingIdAliases = async (scope: ProductScope): Promise<Record<string, string>> => {
    try {
        const raw = await AsyncStorage.getItem(aliasesKey(scope));
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
};

const failedResult = async (
    scope: ProductScope,
    product: SavedProductRecord,
    message: string,
): Promise<ProductMutationResult> => {
    const failed = { ...product, syncState: 'error' as const, syncError: message };
    const all = await loadSavedProducts(scope);
    await persistSafely(scope, all.map((item) => item.id === product.id ? failed : item));
    emitProductSyncChange();
    return {
        product: failed,
        localSaved: true,
        synced: false,
        syncState: 'error',
        pendingAction: failed.pendingAction,
        error: message,
    };
};

export const syncProductRecord = async (
    scope: ProductScope,
    product: SavedProductRecord,
    trigger: 'mutation' | 'automatic' | 'manual' = 'mutation',
): Promise<ProductMutationResult> => {
    const startedAt = Date.now();
    const operation = product.pendingAction ?? 'create';
    debugLog('product-sync', 'product sync started', {
        trigger, operation, listingId: product.id, stallNumber: scope.stallNumber,
    });
    if (!isSupabaseConfigured || !supabase) {
        const message = 'Unable to sync this product because Supabase is not configured.';
        debugError('product-sync', 'product sync unavailable', {
            trigger, operation, listingId: product.id, stallNumber: scope.stallNumber,
            message, durationMs: Date.now() - startedAt,
        });
        return failedResult(scope, product, message);
    }
    const rpc = product.pendingAction === 'archive' ? 'archive_catalog_listing'
        : product.pendingAction === 'update' ? 'update_catalog_listing_with_history' : 'create_catalog_listing_with_history';
    const args = product.pendingAction === 'archive'
        ? { p_listing_id: product.id, p_stall_number: scope.stallNumber }
        : product.pendingAction === 'update'
            ? { p_listing_id: product.id, p_stall_number: scope.stallNumber, p_price: product.pricePerUnit, p_unit: product.unit,
                p_previous_price: product.previousPricePerUnit ?? null, p_previous_unit: product.previousUnit ?? null }
            : { p_listing_id: product.id, p_stall_number: scope.stallNumber, p_name: product.name,
                p_main_category: product.mainCategory, p_section: product.section, p_price: product.pricePerUnit,
                p_unit: product.unit, p_category_id: product.categoryId, p_category_label: product.categoryLabel,
                p_variant: product.variant, p_previous_price: product.previousPricePerUnit ?? null,
                p_previous_unit: product.previousUnit ?? null };
    try {
        const { data, error } = await supabase.rpc(rpc, args);
        if (error) {
            debugError('product-sync', 'product sync failed', {
                trigger, operation, rpc, listingId: product.id, stallNumber: scope.stallNumber,
                message: error.message, code: error.code, durationMs: Date.now() - startedAt,
            });
            return failedResult(scope, product, error.message);
        }
        if (product.pendingAction === 'archive') {
            const all = await loadSavedProducts(scope);
            await persist(scope, all.filter((item) => item.id !== product.id));
            emitProductSyncChange();
            debugLog('product-sync', 'product sync succeeded', {
                trigger, operation, rpc, listingId: product.id, stallNumber: scope.stallNumber,
                durationMs: Date.now() - startedAt,
            });
            return { product: { ...product, syncState: 'synced', pendingAction: undefined, syncError: undefined },
                localSaved: true, synced: true, syncState: 'synced' };
        }
        const synced = await applyRpcResult(scope, product.id, (Array.isArray(data) ? data[0] : data) as ProductsListRow);
        if (!synced) {
            const message = 'The server returned an invalid product record.';
            debugError('product-sync', 'product sync returned invalid data', {
                trigger, operation, rpc, listingId: product.id, stallNumber: scope.stallNumber,
                durationMs: Date.now() - startedAt,
            });
            return failedResult(scope, product, message);
        }
        emitProductSyncChange();
        debugLog('product-sync', 'product sync succeeded', {
            trigger, operation, rpc, listingId: synced.id, stallNumber: scope.stallNumber,
            durationMs: Date.now() - startedAt,
        });
        return { product: synced, localSaved: true, synced: true, syncState: 'synced' };
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Unexpected product synchronization error.';
        debugError('product-sync', 'product sync threw an exception', {
            trigger, operation, rpc, listingId: product.id, stallNumber: scope.stallNumber,
            message, durationMs: Date.now() - startedAt,
        });
        return failedResult(scope, product, message);
    }
};

export const saveProductRecord = async (scope: ProductScope, input: SaveProductInput): Promise<ProductMutationResult> => {
    if (!input.name.trim() || !input.mainCategory.trim() || !input.section.trim()
        || !Number.isFinite(input.pricePerUnit) || input.pricePerUnit <= 0 || !isProductUnit(input.unit)) {
        return { product: null, localSaved: false, synced: false, syncState: 'error', error: 'Enter a valid product, positive selling price, and unit.' };
    }
    const existing = await loadSavedProducts(scope);
    const candidate = { ...input, variant: input.variant?.trim() ?? '' };
    const duplicate = existing.find((item) => !item.archivedAt && identity(item) === identity(candidate as SavedProductRecord));
    const now = Date.now();
    const listingChanged = Boolean(duplicate)
        && (duplicate!.pricePerUnit !== input.pricePerUnit || duplicate!.unit !== input.unit);
    const record: SavedProductRecord = {
        id: duplicate?.id ?? newListingId(), accountId: scope.accountId, businessId: scope.businessId, stallNumber: scope.stallNumber,
        name: normalizeCategoryLabel(input.name), categoryId: input.categoryId, categoryLabel: normalizeCategoryLabel(input.categoryLabel),
        mainCategory: normalizeCategoryLabel(input.mainCategory), section: normalizeCategoryLabel(input.section),
        variant: candidate.variant, catalogProductId: input.catalogProductId,
        pricePerUnit: input.pricePerUnit, unit: input.unit,
        ...(listingChanged
            ? { previousPricePerUnit: duplicate!.pricePerUnit, previousUnit: duplicate!.unit }
            : duplicate?.previousPricePerUnit && duplicate.previousUnit
                ? { previousPricePerUnit: duplicate.previousPricePerUnit, previousUnit: duplicate.previousUnit }
                : {}),
        createdAt: duplicate?.createdAt ?? now, updatedAt: now,
        syncState: 'pending', pendingAction: duplicate?.syncState === 'synced' ? 'update' : 'create',
    };
    if (!(await persistSafely(scope, [record, ...existing.filter((item) => item.id !== record.id)]))) {
        return { product: null, localSaved: false, synced: false, syncState: 'error', error: 'Unable to save this product locally for synchronization.' };
    }
    emitProductSyncChange();
    return syncProductRecord(scope, record);
};

export const updateProductRecord = async (scope: ProductScope, productId: string, pricePerUnit: number, unit: ProductUnit): Promise<ProductMutationResult> => {
    if (!Number.isFinite(pricePerUnit) || pricePerUnit <= 0 || !isProductUnit(unit)) {
        return { product: null, localSaved: false, synced: false, syncState: 'error', error: 'Enter a positive selling price and valid unit.' };
    }
    const existing = await loadSavedProducts(scope);
    const current = existing.find((item) => item.id === productId);
    if (!current) return { product: null, localSaved: false, synced: false, syncState: 'error', error: 'This product is no longer available.' };
    const pendingAction: ProductPendingAction = current.syncState === 'synced' ? 'update' : (current.pendingAction === 'archive' ? 'update' : current.pendingAction ?? 'create');
    const listingChanged = current.pricePerUnit !== pricePerUnit || current.unit !== unit;
    const updated: SavedProductRecord = {
        ...current,
        pricePerUnit,
        unit,
        ...(listingChanged ? { previousPricePerUnit: current.pricePerUnit, previousUnit: current.unit } : {}),
        updatedAt: Date.now(),
        syncState: 'pending',
        pendingAction,
        syncError: undefined,
    };
    if (!(await persistSafely(scope, [updated, ...existing.filter((item) => item.id !== productId)]))) {
        return { product: null, localSaved: false, synced: false, syncState: 'error', error: 'Unable to save this product change locally for synchronization.' };
    }
    emitProductSyncChange();
    return syncProductRecord(scope, updated);
};

export const deleteProductRecord = async (scope: ProductScope, productId: string): Promise<ProductMutationResult> => {
    const existing = await loadSavedProducts(scope);
    const current = existing.find((item) => item.id === productId);
    if (!current) return { product: null, localSaved: false, synced: false, syncState: 'error', error: 'This product is no longer available.' };
    if (current.pendingAction === 'create' && current.syncState !== 'synced') {
        if (!(await persistSafely(scope, existing.filter((item) => item.id !== productId)))) {
            return { product: null, localSaved: false, synced: false, syncState: 'error', error: 'Unable to remove this queued product locally.' };
        }
        emitProductSyncChange();
        debugLog('product-sync', 'unsynced local product removed', { listingId: productId, stallNumber: scope.stallNumber });
        return { product: current, localSaved: true, synced: true, syncState: 'synced' };
    }
    const archived = { ...current, archivedAt: current.archivedAt ?? Date.now(), updatedAt: Date.now(), syncState: 'pending' as const, pendingAction: 'archive' as const, syncError: undefined };
    if (!(await persistSafely(scope, [archived, ...existing.filter((item) => item.id !== productId)]))) {
        return { product: null, localSaved: false, synced: false, syncState: 'error', error: 'Unable to save this product removal locally for synchronization.' };
    }
    emitProductSyncChange();
    return syncProductRecord(scope, archived);
};

export const retryProductSync = async (scope: ProductScope, productId: string): Promise<ProductMutationResult> => {
    const products = await loadSavedProducts(scope);
    let product = products.find((item) => item.id === productId);
    if (!product) {
        const aliases = await getListingIdAliases(scope);
        const resolvedId = aliases[productId];
        product = resolvedId ? products.find((item) => item.id === resolvedId) : undefined;
    }
    if (!product || product.syncState === 'synced') {
        return { product: product ?? null, localSaved: Boolean(product), synced: Boolean(product),
            syncState: product?.syncState ?? 'error', error: product ? undefined : 'The queued product change could not be found.' };
    }
    return syncProductRecord(scope, product, 'manual');
};

export const getProductSyncSummary = async (scope: ProductScope): Promise<ProductSyncSummary> => {
    const products = await loadSavedProducts(scope);
    return {
        attempted: 0,
        synced: 0,
        failed: products.filter((item) => item.syncState === 'error').length,
        pending: products.filter((item) => item.syncState === 'pending').length,
    };
};

export const syncProducts = async (scope: ProductScope): Promise<ProductSyncSummary> => {
    const products = await loadSavedProducts(scope);
    const pending = products.filter((item) => item.syncState !== 'synced');
    let synced = 0;
    let failed = 0;
    let lastError: string | undefined;
    debugLog('product-sync', 'product batch retry started', { stallNumber: scope.stallNumber, attempted: pending.length });
    for (const product of pending) {
        const result = await syncProductRecord(scope, product, 'automatic');
        if (result.synced) synced += 1;
        else { failed += 1; lastError = result.error; }
    }
    const summary = { attempted: pending.length, synced, failed, pending: 0, error: lastError };
    debugLog('product-sync', 'product batch retry finished', { stallNumber: scope.stallNumber, ...summary });
    return summary;
};

export const retryAllProductSync = async (scope: ProductScope): Promise<ProductSyncSummary> => {
    const products = await loadSavedProducts(scope);
    const queued = products.filter((item) => item.syncState !== 'synced');
    let synced = 0;
    let failed = 0;
    let lastError: string | undefined;
    debugLog('product-sync', 'manual product batch retry started', { stallNumber: scope.stallNumber, attempted: queued.length });
    for (const product of queued) {
        const result = await syncProductRecord(scope, product, 'manual');
        if (result.synced) synced += 1;
        else { failed += 1; lastError = result.error; }
    }
    const summary = { attempted: queued.length, synced, failed, pending: 0, error: lastError };
    debugLog('product-sync', 'manual product batch retry finished', { stallNumber: scope.stallNumber, ...summary });
    return summary;
};

export const loadMergedProductsByCategoryLabel = async (scope: ProductScope, categoryLabel: string) =>
    filterProductsByCategoryLabel(await loadScopedProducts(scope), categoryLabel);

export const loadListingCategories = async (scope: ProductScope): Promise<CategoryType[]> => {
    const products = await loadScopedProducts(scope);
    return buildListingCategories(products);
};
