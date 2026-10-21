import { useWebSocket } from "@vueuse/core";
import { computed, inject, onScopeDispose, ref, type ComputedRef, type InjectionKey } from "vue";

import {
  parseLiveMessage,
  routeMessage,
  type LiveChange,
  type LiveKind,
  type LiveSubscription,
} from "./route-message.ts";

// connecting: the first connection is still opening, so no badge yet.
export type LiveStatus = "connecting" | "connected" | "reconnecting" | "offline";

export type LiveApi = {
  status: ComputedRef<LiveStatus>;
  subscribe: (subscription: LiveSubscription) => () => void;
};

export const liveKey: InjectionKey<LiveApi> = Symbol("live");

// About 5 minutes of retries, with the delay doubling up to 15 s. After that the badge says the updates are off.
const RECONNECT_ATTEMPTS = 20;
const RECONNECT_MAX_DELAY_MS = 15_000;

const socketUrl = (): string => {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${window.location.host}/api/live`;
};

// Opens the app's one live connection. Call it once, in the root component, and provide the result.
export const useLive = (): LiveApi => {
  const subscriptions = new Set<LiveSubscription>();
  // The id of the last change received. Sent in hello, so a reconnect gets only what it missed.
  let lastId: string | undefined;
  const hasConnected = ref(false);
  const isOffline = ref(false);

  const { status: socketStatus, send } = useWebSocket(socketUrl(), {
    autoReconnect: {
      retries: RECONNECT_ATTEMPTS,
      delay: (attempt) => Math.min(1000 * 2 ** (attempt - 1), RECONNECT_MAX_DELAY_MS),
      onFailed: () => {
        isOffline.value = true;
      },
    },
    onConnected: () => {
      hasConnected.value = true;
      isOffline.value = false;
      send(JSON.stringify({ type: "hello", lastId }));
    },
    onMessage: (_socket, event) => {
      const message = parseLiveMessage(String(event.data));
      if (message === null) return;
      if (message.type === "change") lastId = message.id;
      routeMessage(message, subscriptions);
    },
  });

  const status = computed<LiveStatus>(() => {
    if (socketStatus.value === "OPEN") return "connected";
    if (isOffline.value) return "offline";
    return hasConnected.value ? "reconnecting" : "connecting";
  });

  const subscribe = (subscription: LiveSubscription): (() => void) => {
    subscriptions.add(subscription);
    return () => {
      subscriptions.delete(subscription);
    };
  };

  return { status, subscribe };
};

export const useLiveApi = (): LiveApi => {
  const live = inject(liveKey);
  if (live === undefined) throw new Error("No live connection. Call useLive() in a parent component.");
  return live;
};

// Calls onChange for the listed kinds and onResync for every resync. Unsubscribes when the component unmounts.
export const useLiveSubscription = (
  kinds: readonly LiveKind[],
  onChange: (change: LiveChange) => void,
  onResync: () => void,
): void => {
  const unsubscribe = useLiveApi().subscribe({ kinds, onChange, onResync });
  onScopeDispose(unsubscribe);
};
