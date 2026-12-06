import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { fetchBillingBills, MonthlyBillBalance } from './billing';
import { debugError, debugWarn } from './debugLogging';
import { fetchNotifications, MobileNotification } from './mobileNotifications';
import { formatNotificationTitle } from './notificationPresentation';

export const BILLING_NOTIFICATION_CHANNEL_ID = 'billing-alerts-v1';
export const BILLING_NOTIFICATION_BEHAVIOR_VERSION = 1;
const STORAGE_PREFIX = '@pos/local-billing-notifications:v1:';
const RECENT_EVENT_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_EVENT_HISTORY = 500;

export type BillingReminderKind = 'due_soon' | 'due_today' | 'overdue';

type ReminderEntry = {
    dueDate: string;
    notificationIds: Partial<Record<BillingReminderKind, string>>;
    preparedKinds: BillingReminderKind[];
};

type LocalBillingNotificationState = {
    version: number;
    reminders: Record<string, ReminderEntry>;
    handledEvents: Record<string, string>;
    handledLogicalKeys: Record<string, string>;
    eventNotificationIds: Record<string, string>;
};

export type LocalBillingReconcileResult = {
    scheduled: number;
    immediate: number;
    cancelled: number;
    permission: 'granted' | 'denied' | 'unsupported';
};

const REMINDER_KINDS: BillingReminderKind[] = ['due_soon', 'due_today', 'overdue'];
const IMMEDIATE_EVENT_TYPES = new Set([
    'billing_submitted',
    'billing_payment_reminder',
    'billing_payment_received',
    'billing_paid',
]);

const emptyState = (): LocalBillingNotificationState => ({
    version: BILLING_NOTIFICATION_BEHAVIOR_VERSION,
    reminders: {},
    handledEvents: {},
    handledLogicalKeys: {},
    eventNotificationIds: {},
});

const storageKey = (accountId: number) => `${STORAGE_PREFIX}${accountId}`;

const readState = async (accountId: number): Promise<LocalBillingNotificationState> => {
    try {
        const raw = await AsyncStorage.getItem(storageKey(accountId));
        if (!raw) return emptyState();
        const parsed = JSON.parse(raw) as Partial<LocalBillingNotificationState>;
        if (!parsed || parsed.version !== BILLING_NOTIFICATION_BEHAVIOR_VERSION) return emptyState();
        return {
            version: BILLING_NOTIFICATION_BEHAVIOR_VERSION,
            reminders: parsed.reminders && typeof parsed.reminders === 'object' ? parsed.reminders : {},
            handledEvents: parsed.handledEvents && typeof parsed.handledEvents === 'object'
                ? parsed.handledEvents : {},
            handledLogicalKeys: parsed.handledLogicalKeys && typeof parsed.handledLogicalKeys === 'object'
                ? parsed.handledLogicalKeys : {},
            eventNotificationIds: parsed.eventNotificationIds && typeof parsed.eventNotificationIds === 'object'
                ? parsed.eventNotificationIds : {},
        };
    } catch (error) {
        debugWarn('notifications', 'failed to read local billing notification state', { error });
        return emptyState();
    }
};

const writeState = async (accountId: number, state: LocalBillingNotificationState) => {
    await AsyncStorage.setItem(storageKey(accountId), JSON.stringify(state));
};

const dateParts = (value: string): [number, number, number] | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!match) return null;
    const parts: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
    return parts.every(Number.isSafeInteger) ? parts : null;
};

const REMINDER_DAY_OFFSETS: Record<BillingReminderKind, number> = {
    due_soon: -3,
    due_today: 0,
    overdue: 1,
};

/** Returns 09:00 Asia/Manila (01:00 UTC) for the reminder's calendar day. */
export const getBillingReminderDate = (dueDate: string, kind: BillingReminderKind): Date | null => {
    const parts = dateParts(dueDate);
    if (!parts) return null;
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + REMINDER_DAY_OFFSETS[kind], 1, 0, 0, 0));
};

export const getMostUrgentMissedReminder = (
    dueDate: string,
    now: Date,
    preparedKinds: BillingReminderKind[] = [],
): BillingReminderKind | null => {
    const prepared = new Set(preparedKinds);
    return [...REMINDER_KINDS].reverse().find((kind) => {
        const reminderDate = getBillingReminderDate(dueDate, kind);
        return reminderDate !== null && reminderDate.getTime() <= now.getTime() && !prepared.has(kind);
    }) ?? null;
};

export const getBillingReminderIdentifier = (
    accountId: number,
    monthlyBillId: number,
    kind: BillingReminderKind,
) => `billing-v${BILLING_NOTIFICATION_BEHAVIOR_VERSION}-${accountId}-${monthlyBillId}-${kind}`;

export const getLocalBillingNotificationDestination = (data: Record<string, unknown>) => {
    const notificationType = typeof data.notificationType === 'string' ? data.notificationType : '';
    if (!notificationType.startsWith('billing_')) return { pathname: '/notifications' as const };
    return {
        pathname: '/rent' as const,
        params: {
            ...(typeof data.billingCycleId === 'number' || typeof data.billingCycleId === 'string'
                ? { billingCycleId: String(data.billingCycleId) } : {}),
            ...(typeof data.billingMonth === 'string' && data.billingMonth
                ? { billingMonth: data.billingMonth } : {}),
        },
    };
};

export const getPushNotificationDestination = getLocalBillingNotificationDestination;

let handlerConfigured = false;

export const configureLocalNotificationHandler = () => {
    if (handlerConfigured) return;
    Notifications.setNotificationHandler({
        handleNotification: async () => ({
            shouldPlaySound: true,
            shouldSetBadge: true,
            shouldShowBanner: true,
            shouldShowList: true,
        }),
    });
    handlerConfigured = true;
};

export const ensureBillingNotificationChannel = async () => {
    if (Platform.OS !== 'android') return;
    await Notifications.setNotificationChannelAsync(BILLING_NOTIFICATION_CHANNEL_ID, {
        name: 'Billing alerts',
        description: 'New bills, payment updates, due dates, and overdue reminders.',
        importance: Notifications.AndroidImportance.MAX,
        sound: 'default',
        enableVibrate: true,
        vibrationPattern: [0, 250, 150, 250],
        enableLights: true,
        lightColor: '#2f5ada',
        showBadge: true,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
};

export const ensureLocalNotificationPermission = async (): Promise<'granted' | 'denied' | 'unsupported'> => {
    if (Platform.OS !== 'android') return 'unsupported';
    try {
        await ensureBillingNotificationChannel();
        let permissions = await Notifications.getPermissionsAsync();
        if (!permissions.granted && permissions.canAskAgain !== false) {
            permissions = await Notifications.requestPermissionsAsync();
        }
        return permissions.granted ? 'granted' : 'denied';
    } catch (error) {
        debugError('notifications', 'failed to configure local notification permission', { error });
        return 'denied';
    }
};

const cancelAndDismiss = async (notificationId: string) => {
    await Notifications.cancelScheduledNotificationAsync(notificationId).catch(() => undefined);
    await Notifications.dismissNotificationAsync(notificationId).catch(() => undefined);
};

const money = (amount: number) => `₱${amount.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
})}`;

const reminderContent = (bill: MonthlyBillBalance, kind: BillingReminderKind) => {
    const titles: Record<BillingReminderKind, string> = {
        due_soon: 'Bill Due Soon',
        due_today: 'Bill Due Today',
        overdue: 'Billing Overdue',
    };
    const bodies: Record<BillingReminderKind, string> = {
        due_soon: `${money(bill.balance)} for stall ${bill.stallNumber} is due on ${bill.dueDate}.`,
        due_today: `${money(bill.balance)} for stall ${bill.stallNumber} is due today.`,
        overdue: `${money(bill.balance)} for stall ${bill.stallNumber} is overdue.`,
    };
    return {
        title: titles[kind],
        body: bodies[kind],
        data: {
            notificationType: kind === 'due_soon' ? 'billing_due_soon'
                : kind === 'due_today' ? 'billing_due_today' : 'billing_overdue',
            billingCycleId: bill.billingCycleId,
            billingMonth: bill.billingMonth,
            monthlyBillId: bill.monthlyBillId,
        },
        sound: 'default' as const,
        priority: Notifications.AndroidNotificationPriority.MAX,
        vibrate: [0, 250, 150, 250],
        color: '#2f5ada',
        autoDismiss: true,
        interruptionLevel: 'active' as const,
    };
};

const eventContent = (notification: MobileNotification) => ({
    title: formatNotificationTitle(notification),
    body: notification.message || 'You have a new billing notification.',
    data: {
        notificationId: notification.notificationId,
        notificationType: notification.notificationType,
        businessId: notification.businessId,
        billingCycleId: notification.billingCycleId,
        billingMonth: notification.billingMonth,
        stallNumber: notification.stallNumber,
    },
    sound: 'default' as const,
    priority: Notifications.AndroidNotificationPriority.MAX,
    vibrate: [0, 250, 150, 250],
    color: '#2f5ada',
    autoDismiss: true,
    interruptionLevel: 'active' as const,
});

const immediateTrigger = (): Notifications.NotificationTriggerInput => (
    Platform.OS === 'android' ? { channelId: BILLING_NOTIFICATION_CHANNEL_ID } : null
);

const eventLogicalKey = (notification: MobileNotification): string => {
    if (notification.notificationType === 'billing_submitted' || notification.notificationType === 'billing_paid') {
        return `${notification.notificationType}:${notification.businessId}:${notification.billingCycleId ?? notification.billingMonth ?? 'unknown'}`;
    }
    return `${notification.notificationType}:${notification.notificationId}`;
};

const trimRecord = (record: Record<string, string>): Record<string, string> => Object.fromEntries(
    Object.entries(record)
        .sort(([, first], [, second]) => second.localeCompare(first))
        .slice(0, MAX_EVENT_HISTORY),
);

export const reconcileLocalBillingNotifications = async ({
    accountId,
    businessId,
    now = new Date(),
}: {
    accountId: number;
    businessId?: number | null;
    now?: Date;
}): Promise<LocalBillingReconcileResult> => {
    const permission = await ensureLocalNotificationPermission();
    const result: LocalBillingReconcileResult = { scheduled: 0, immediate: 0, cancelled: 0, permission };
    if (permission !== 'granted') return result;

    const state = await readState(accountId);
    const [billsResult, eventsResult, scheduledResult] = await Promise.allSettled([
        fetchBillingBills({ businessId }),
        fetchNotifications(accountId, 'unread'),
        Notifications.getAllScheduledNotificationsAsync(),
    ]);
    const scheduledIds = new Set(
        scheduledResult.status === 'fulfilled'
            ? scheduledResult.value.map((request) => request.identifier)
            : [],
    );

    if (billsResult.status === 'fulfilled') {
        const activeBills = billsResult.value.filter((bill) => bill.balance > 0 && bill.status !== 'fully_paid');
        const activeBillIds = new Set(activeBills.map((bill) => String(bill.monthlyBillId)));

        for (const [billId, entry] of Object.entries(state.reminders)) {
            if (activeBillIds.has(billId)) continue;
            await Promise.all(Object.values(entry.notificationIds).map(async (id) => {
                if (!id) return;
                await cancelAndDismiss(id);
                result.cancelled += 1;
            }));
            delete state.reminders[billId];
        }

        for (const bill of activeBills) {
            if (!dateParts(bill.dueDate)) continue;
            const billId = String(bill.monthlyBillId);
            let entry: ReminderEntry | undefined = state.reminders[billId];
            if (entry && entry.dueDate !== bill.dueDate) {
                await Promise.all(Object.values(entry.notificationIds).map(async (id) => {
                    if (!id) return;
                    await cancelAndDismiss(id);
                    result.cancelled += 1;
                }));
                entry = undefined;
            }
            entry ??= { dueDate: bill.dueDate, notificationIds: {}, preparedKinds: [] };
            const prepared = new Set(entry.preparedKinds);
            const missedKind = getMostUrgentMissedReminder(bill.dueDate, now, entry.preparedKinds);

            if (missedKind) {
                const id = getBillingReminderIdentifier(accountId, bill.monthlyBillId, missedKind);
                await Notifications.scheduleNotificationAsync({
                    identifier: id,
                    content: reminderContent(bill, missedKind),
                    trigger: immediateTrigger(),
                });
                entry.notificationIds[missedKind] = id;
                for (const kind of REMINDER_KINDS) {
                    const trigger = getBillingReminderDate(bill.dueDate, kind);
                    if (trigger && trigger.getTime() <= now.getTime()) prepared.add(kind);
                }
                result.immediate += 1;
            }

            for (const kind of REMINDER_KINDS) {
                const triggerDate = getBillingReminderDate(bill.dueDate, kind);
                if (!triggerDate || triggerDate.getTime() <= now.getTime()) continue;
                const id = getBillingReminderIdentifier(accountId, bill.monthlyBillId, kind);
                if (!scheduledIds.has(id)) {
                    await Notifications.scheduleNotificationAsync({
                        identifier: id,
                        content: reminderContent(bill, kind),
                        trigger: {
                            type: Notifications.SchedulableTriggerInputTypes.DATE,
                            date: triggerDate,
                            channelId: BILLING_NOTIFICATION_CHANNEL_ID,
                        },
                    });
                    scheduledIds.add(id);
                    result.scheduled += 1;
                }
                entry.notificationIds[kind] = id;
                prepared.add(kind);
            }
            entry.preparedKinds = Array.from(prepared);
            state.reminders[billId] = entry;
        }
    } else {
        debugWarn('notifications', 'local bill notification reconciliation skipped', { error: billsResult.reason });
    }

    if (eventsResult.status === 'fulfilled') {
        const cutoff = now.getTime() - RECENT_EVENT_WINDOW_MS;
        for (const notification of [...eventsResult.value].reverse()) {
            const eventId = String(notification.notificationId);
            if (state.handledEvents[eventId]) continue;
            const createdAt = new Date(notification.createdAt);
            const createdISO = Number.isNaN(createdAt.getTime()) ? now.toISOString() : createdAt.toISOString();
            state.handledEvents[eventId] = createdISO;
            if (!IMMEDIATE_EVENT_TYPES.has(notification.notificationType) || createdAt.getTime() < cutoff) continue;
            const logicalKey = eventLogicalKey(notification);
            if (state.handledLogicalKeys[logicalKey]) continue;
            const nativeId = `billing-event-v${BILLING_NOTIFICATION_BEHAVIOR_VERSION}-${accountId}-${eventId}`;
            await Notifications.scheduleNotificationAsync({
                identifier: nativeId,
                content: eventContent(notification),
                trigger: immediateTrigger(),
            });
            state.handledLogicalKeys[logicalKey] = createdISO;
            state.eventNotificationIds[eventId] = nativeId;
            result.immediate += 1;
        }
    } else {
        debugWarn('notifications', 'local billing event reconciliation skipped', { error: eventsResult.reason });
    }

    state.handledEvents = trimRecord(state.handledEvents);
    state.handledLogicalKeys = trimRecord(state.handledLogicalKeys);
    state.eventNotificationIds = Object.fromEntries(
        Object.entries(state.eventNotificationIds).filter(([eventId]) => state.handledEvents[eventId]),
    );
    await writeState(accountId, state);
    return result;
};

export const cancelLocalBillingNotifications = async (accountId: number): Promise<void> => {
    const state = await readState(accountId);
    const ids = new Set<string>([
        ...Object.values(state.reminders).flatMap((entry) => Object.values(entry.notificationIds)),
        ...Object.values(state.eventNotificationIds),
    ].filter((id): id is string => Boolean(id)));
    await Promise.all(Array.from(ids, cancelAndDismiss));
    await AsyncStorage.removeItem(storageKey(accountId));
};
