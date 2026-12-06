import { PropsWithChildren, useCallback, useEffect, useRef } from 'react';
import * as Notifications from 'expo-notifications';
import { useRouter } from 'expo-router';
import { AppState } from 'react-native';

import { useAuthSession } from './authSession';
import { debugError } from './debugLogging';
import {
    cancelLocalBillingNotifications,
    configureLocalNotificationHandler,
    getLocalBillingNotificationDestination,
    reconcileLocalBillingNotifications,
} from './pushNotifications';
import { supabase } from './supabase';

const RECONCILE_INTERVAL_MS = 30_000;

configureLocalNotificationHandler();

export const LocalBillingNotificationsProvider = ({ children }: PropsWithChildren) => {
    const router = useRouter();
    const { currentUser, isAuthenticated } = useAuthSession();
    const handledResponseId = useRef<string | null>(null);
    const previousAccountId = useRef<number | null>(null);
    const reconciling = useRef(false);
    const reconcileRequested = useRef(false);

    const reconcile = useCallback(async () => {
        if (!isAuthenticated || !currentUser?.accountId) return;
        if (reconciling.current) {
            reconcileRequested.current = true;
            return;
        }
        reconciling.current = true;
        try {
            await reconcileLocalBillingNotifications({
                accountId: currentUser.accountId,
                businessId: currentUser.businessId,
            });
        } catch (error) {
            debugError('notifications', 'local billing notification reconciliation failed', { error });
        } finally {
            reconciling.current = false;
            if (reconcileRequested.current) {
                reconcileRequested.current = false;
                setTimeout(() => { void reconcile(); }, 0);
            }
        }
    }, [currentUser?.accountId, currentUser?.businessId, isAuthenticated]);

    const handleResponse = useCallback((response: Notifications.NotificationResponse | null | undefined) => {
        if (!response || !isAuthenticated || !currentUser) return;
        const responseId = response.notification.request.identifier;
        if (handledResponseId.current === responseId) return;
        handledResponseId.current = responseId;
        router.push(getLocalBillingNotificationDestination(response.notification.request.content.data));
    }, [currentUser, isAuthenticated, router]);

    useEffect(() => {
        const nextAccountId = currentUser?.accountId ?? null;
        const priorAccountId = previousAccountId.current;
        previousAccountId.current = nextAccountId;
        if (priorAccountId && priorAccountId !== nextAccountId) {
            void cancelLocalBillingNotifications(priorAccountId);
        }
    }, [currentUser?.accountId]);

    useEffect(() => {
        if (!isAuthenticated || !currentUser?.accountId) return undefined;
        void reconcile();
        const interval = setInterval(() => {
            if (AppState.currentState === 'active') void reconcile();
        }, RECONCILE_INTERVAL_MS);
        const appState = AppState.addEventListener('change', (state) => {
            if (state === 'active') void reconcile();
        });
        return () => {
            clearInterval(interval);
            appState.remove();
        };
    }, [currentUser?.accountId, currentUser?.businessId, isAuthenticated, reconcile]);

    useEffect(() => {
        if (!isAuthenticated || !currentUser?.accountId || !supabase) return undefined;
        const client = supabase;
        const channel = client
            .channel(`pos-billing-notifications:${currentUser.accountId}`)
            .on('postgres_changes', {
                event: 'INSERT',
                schema: 'public',
                table: 'notifications',
                filter: `recipient_account_id=eq.${currentUser.accountId}`,
            }, () => { void reconcile(); })
            .subscribe();
        return () => { void client.removeChannel(channel); };
    }, [currentUser?.accountId, isAuthenticated, reconcile]);

    useEffect(() => {
        const responseSubscription = Notifications.addNotificationResponseReceivedListener(handleResponse);
        void Notifications.getLastNotificationResponseAsync().then(handleResponse);
        return () => responseSubscription.remove();
    }, [handleResponse]);

    return <>{children}</>;
};
