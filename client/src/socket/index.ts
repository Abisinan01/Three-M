import { io } from "socket.io-client";

// The API base URL may end in /api, which the socket server does not use.
const url = (import.meta.env.VITE_SOCKET_URL || "http://localhost:9000").replace(/\/api\/?$/, "");

/** The one connection of the app. useNotificationSocket opens it after login and closes it on logout. */
export const socket = io(url, {
    withCredentials: true,
    autoConnect: false,
});
