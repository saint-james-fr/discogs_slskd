import { useMutation, useQueryClient } from "@tanstack/vue-query";

import { settingsQuery } from "@/app/queries";
import { errorMessage, type SettingsDto } from "@/shared/ipc";

/** A settings command: every one answers with the new settings, which replace the cached ones. */
export const useSettingsMutation = <Input>(send: (input: Input) => Promise<SettingsDto>) => {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: send,
    onSuccess: (settings) => {
      client.setQueryData(settingsQuery.queryKey, settings);
    },
  });
  return {
    ...mutation,
    message: () => (mutation.error.value ? errorMessage(mutation.error.value) : undefined),
  };
};
