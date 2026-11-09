import { inject, provide, ref, type InjectionKey, type Ref } from "vue";

export type ToastTone = "success" | "error" | "info";

export type ToastItem = {
  id: number;
  message: string;
  tone: ToastTone;
};

export type ToastApi = {
  toasts: Ref<ToastItem[]>;
  push: (message: string, tone?: ToastTone, durationMs?: number) => void;
  dismiss: (id: number) => void;
};

const TOAST_KEY: InjectionKey<ToastApi> = Symbol("toast");

export const createToastApi = (): ToastApi => {
  const toasts = ref<ToastItem[]>([]);
  let nextId = 0;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();

  const dismiss = (id: number): void => {
    const timer = timers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(id);
    }
    toasts.value = toasts.value.filter((item) => item.id !== id);
  };

  const push = (message: string, tone: ToastTone = "info", durationMs = 2800): void => {
    const id = ++nextId;
    toasts.value.push({ id, message, tone });
    const timer = setTimeout(() => dismiss(id), durationMs);
    timers.set(id, timer);
  };

  return { toasts, push, dismiss };
};

export const provideToast = (api: ToastApi): void => {
  provide(TOAST_KEY, api);
};

export const useToast = (): ToastApi => {
  const api = inject(TOAST_KEY);
  if (api === undefined) throw new Error("useToast() called without provideToast()");
  return api;
};
