const mockGetPermissions = jest.fn();
const mockRequestPermissions = jest.fn();
const mockSetChannel = jest.fn();
const mockSchedule = jest.fn();
const mockGetScheduled = jest.fn();
const mockCancel = jest.fn();
const mockDismiss = jest.fn();
const mockFetchBills = jest.fn();
const mockFetchNotifications = jest.fn();
const mockStorage = new Map<string, string>();

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-notifications', () => ({
    AndroidImportance: { MAX: 5 },
    AndroidNotificationVisibility: { PUBLIC: 1 },
    AndroidNotificationPriority: { MAX: 'max' },
    SchedulableTriggerInputTypes: { DATE: 'date' },
    setNotificationHandler: jest.fn(),
    setNotificationChannelAsync: (...args: unknown[]) => mockSetChannel(...args),
    getPermissionsAsync: () => mockGetPermissions(),
    requestPermissionsAsync: () => mockRequestPermissions(),
    scheduleNotificationAsync: (...args: unknown[]) => mockSchedule(...args),
    getAllScheduledNotificationsAsync: () => mockGetScheduled(),
    cancelScheduledNotificationAsync: (...args: unknown[]) => mockCancel(...args),
    dismissNotificationAsync: (...args: unknown[]) => mockDismiss(...args),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
    getItem: (key: string) => Promise.resolve(mockStorage.get(key) ?? null),
    setItem: (key: string, value: string) => { mockStorage.set(key, value); return Promise.resolve(); },
    removeItem: (key: string) => { mockStorage.delete(key); return Promise.resolve(); },
}));
jest.mock('../src/lib/billing', () => ({
    fetchBillingBills: (...args: unknown[]) => mockFetchBills(...args),
}));
jest.mock('../src/lib/mobileNotifications', () => ({
    fetchNotifications: (...args: unknown[]) => mockFetchNotifications(...args),
}));
jest.mock('../src/lib/debugLogging', () => ({
    debugWarn: jest.fn(),
    debugError: jest.fn(),
}));

import {
    cancelLocalBillingNotifications,
    ensureLocalNotificationPermission,
    getBillingReminderDate,
    getBillingReminderIdentifier,
    getMostUrgentMissedReminder,
    getPushNotificationDestination,
    reconcileLocalBillingNotifications,
} from '../src/lib/pushNotifications';
import type { MonthlyBillBalance } from '../src/lib/billing';
import type { MobileNotification } from '../src/lib/mobileNotifications';

const bill = (overrides: Partial<MonthlyBillBalance> = {}): MonthlyBillBalance => ({
    monthlyBillId: 10,
    billingCycleId: 20,
    businessOwnerId: 30,
    businessId: 40,
    stallNumber: 'A-1',
    billingMonth: '2026-10-01',
    dueDate: '2026-10-10',
    ownerName: 'Owner',
    businessName: 'Shop',
    issuedAt: '2026-10-01T00:00:00Z',
    totalAmount: 1000,
    rentAmount: 1000,
    electricityAmount: 0,
    waterAmount: 0,
    otherAmount: 0,
    appliedAmount: 0,
    balance: 1000,
    status: 'pending',
    isArrears: false,
    chargeBreakdown: [],
    paymentHistory: [],
    ...overrides,
});

const event = (overrides: Partial<MobileNotification> = {}): MobileNotification => ({
    notificationId: 50,
    recipientType: 'business_owner',
    recipientAccountId: 1,
    businessOwnerId: 30,
    businessId: 40,
    stallNumber: 'A-1',
    billingCycleId: 20,
    billingMonth: '2026-10-01',
    notificationType: 'billing_submitted',
    title: 'Monthly Bill',
    message: 'A new monthly bill was submitted.',
    status: 'unread',
    createdAt: '2026-10-01T01:00:00Z',
    readAt: null,
    ...overrides,
});

describe('local Android billing notifications', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockStorage.clear();
        mockGetPermissions.mockResolvedValue({ granted: true, status: 'granted', canAskAgain: true });
        mockRequestPermissions.mockResolvedValue({ granted: true, status: 'granted', canAskAgain: true });
        mockSchedule.mockImplementation(({ identifier }: { identifier: string }) => Promise.resolve(identifier));
        mockGetScheduled.mockResolvedValue([]);
        mockCancel.mockResolvedValue(undefined);
        mockDismiss.mockResolvedValue(undefined);
        mockFetchBills.mockResolvedValue([]);
        mockFetchNotifications.mockResolvedValue([]);
    });

    test('calculates all reminders at 09:00 Asia/Manila', () => {
        expect(getBillingReminderDate('2026-10-10', 'due_soon')?.toISOString()).toBe('2026-10-07T01:00:00.000Z');
        expect(getBillingReminderDate('2026-10-10', 'due_today')?.toISOString()).toBe('2026-10-10T01:00:00.000Z');
        expect(getBillingReminderDate('2026-10-10', 'overdue')?.toISOString()).toBe('2026-10-11T01:00:00.000Z');
        expect(getBillingReminderIdentifier(1, 10, 'due_today')).toBe('billing-v1-1-10-due_today');
    });

    test('chooses only the most urgent missed reminder', () => {
        expect(getMostUrgentMissedReminder('2026-10-10', new Date('2026-10-10T02:00:00Z'))).toBe('due_today');
        expect(getMostUrgentMissedReminder('2026-10-10', new Date('2026-10-12T00:00:00Z'))).toBe('overdue');
        expect(getMostUrgentMissedReminder(
            '2026-10-10', new Date('2026-10-12T00:00:00Z'), ['due_soon', 'due_today', 'overdue'],
        )).toBeNull();
    });

    test('does not schedule when Android notification permission is denied', async () => {
        mockGetPermissions.mockResolvedValue({ granted: false, status: 'undetermined', canAskAgain: true });
        mockRequestPermissions.mockResolvedValue({ granted: false, status: 'denied', canAskAgain: false });

        await expect(ensureLocalNotificationPermission()).resolves.toBe('denied');
        await expect(reconcileLocalBillingNotifications({ accountId: 1, businessId: 40 }))
            .resolves.toEqual(expect.objectContaining({ permission: 'denied' }));
        expect(mockSchedule).not.toHaveBeenCalled();
    });

    test('schedules future reminders and immediately presents a new submitted bill once', async () => {
        mockFetchBills.mockResolvedValue([bill()]);
        mockFetchNotifications.mockResolvedValue([event()]);

        const first = await reconcileLocalBillingNotifications({
            accountId: 1,
            businessId: 40,
            now: new Date('2026-10-01T02:00:00Z'),
        });
        mockGetScheduled.mockResolvedValue([
            { identifier: 'billing-v1-1-10-due_soon' },
            { identifier: 'billing-v1-1-10-due_today' },
            { identifier: 'billing-v1-1-10-overdue' },
        ]);
        const second = await reconcileLocalBillingNotifications({
            accountId: 1,
            businessId: 40,
            now: new Date('2026-10-01T02:01:00Z'),
        });

        expect(first).toEqual(expect.objectContaining({ scheduled: 3, immediate: 1 }));
        expect(second).toEqual(expect.objectContaining({ scheduled: 0, immediate: 0 }));
        expect(mockSchedule).toHaveBeenCalledTimes(4);
        expect(mockSchedule).toHaveBeenCalledWith(expect.objectContaining({
            identifier: 'billing-event-v1-1-50',
            content: expect.objectContaining({ title: 'Monthly Bill - October 2026' }),
            trigger: { channelId: 'billing-alerts-v1' },
        }));
    });

    test('baselines billing events older than 24 hours without presenting them', async () => {
        mockFetchNotifications.mockResolvedValue([event({ createdAt: '2026-09-29T00:00:00Z' })]);
        const result = await reconcileLocalBillingNotifications({
            accountId: 1,
            businessId: 40,
            now: new Date('2026-10-01T02:00:00Z'),
        });
        expect(result.immediate).toBe(0);
        expect(mockSchedule).not.toHaveBeenCalled();
    });

    test('cancels prepared reminders when the bill becomes fully paid', async () => {
        mockFetchBills.mockResolvedValue([bill()]);
        await reconcileLocalBillingNotifications({
            accountId: 1, businessId: 40, now: new Date('2026-10-01T02:00:00Z'),
        });
        mockFetchBills.mockResolvedValue([bill({ status: 'fully_paid', balance: 0 })]);

        const result = await reconcileLocalBillingNotifications({
            accountId: 1, businessId: 40, now: new Date('2026-10-02T02:00:00Z'),
        });

        expect(result.cancelled).toBe(3);
        expect(mockCancel).toHaveBeenCalledTimes(3);
        expect(mockDismiss).toHaveBeenCalledTimes(3);
    });

    test('cleans up all local billing notifications on logout', async () => {
        mockFetchBills.mockResolvedValue([bill()]);
        await reconcileLocalBillingNotifications({
            accountId: 1, businessId: 40, now: new Date('2026-10-01T02:00:00Z'),
        });
        await cancelLocalBillingNotifications(1);
        expect(mockCancel).toHaveBeenCalledTimes(3);
        expect(mockStorage.size).toBe(0);
    });
});

describe('local notification navigation', () => {
    test('routes billing notifications to the focused bill', () => {
        expect(getPushNotificationDestination({
            notificationType: 'billing_submitted',
            billingCycleId: 42,
            billingMonth: '2026-10-01',
        })).toEqual({
            pathname: '/rent',
            params: { billingCycleId: '42', billingMonth: '2026-10-01' },
        });
    });

    test('routes non-billing notifications to the notification list', () => {
        expect(getPushNotificationDestination({ notificationType: 'vendor_compliance_requested' }))
            .toEqual({ pathname: '/notifications' });
    });
});
