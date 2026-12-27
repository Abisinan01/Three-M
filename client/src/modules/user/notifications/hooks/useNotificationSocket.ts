import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { refreshAccount } from '@utils/refresh-account';
import { useUserStore } from '@stores/user/UserStore';
import { useAdminStore } from '@stores/admin/useAdminStore';
import { socket } from '@socket';
import { useNotificationStore } from '@stores/notification/useNotificationStore';
import { toast } from 'sonner';

import type { Notification } from '../types/notification.types';

export const useNotificationSocket = () => {
    const queryClient = useQueryClient();
    const isUser = useUserStore((state) => state.isAuthenticated);
    const isAdmin = useAdminStore((state) => state.isAuthenticated);
    const isLoggedIn = isUser || isAdmin;
    const addNotification = useNotificationStore((state) => state.addNotification);

    useEffect(() => {
        if (!isLoggedIn) return;

        // The server drops a socket whose session has expired, and such a drop is not retried
        // automatically. By the next attempt an API call has renewed the session.
        let retry: ReturnType<typeof setTimeout>;
        const handleDrop = (reason: string) => {
            if (reason === "io server disconnect") retry = setTimeout(() => socket.connect(), 5000);
        };

        socket.on("disconnect", handleDrop);
        socket.connect();

        return () => {
            clearTimeout(retry);
            socket.off("disconnect", handleDrop);
            socket.disconnect();
        };
    }, [isLoggedIn]);

    useEffect(() => {
        const handler = (data: Notification) => {
            addNotification(data as unknown as Parameters<typeof addNotification>[0]);
            
            // Orders and installments are filled in the background, and this is how we learn of it.
            refreshAccount(queryClient);

            // Trigger visual toast
            toast.info(data.title || 'New Notification', {
                description: data.message,
                duration: 5000,
            });
        };

        socket.on("notification", handler);

        return () => {
            socket.off("notification", handler);
        };
    }, [addNotification, queryClient]);
};
