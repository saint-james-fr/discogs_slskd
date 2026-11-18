import { useMutation, useQueryClient } from "@tanstack/vue-query";

import { settingsQuery } from "@/app/queries";
import { errorMessage, type SettingsDto } from "@/shared/ipc";

const settingsMutationKey = ["settings"] as const;

/**
 * A settings command: every one answers with the new settings, which replace the cached ones.
 *
 * Settings commands run one at a time (one mutation scope), and `send` gets the cached settings as they are when
 * its turn comes, so a command can fill in fields from the latest state rather than from a stale prop. With
 * `optimistic`, the cache shows the change at once; a failure refetches the stored settings. A reply only
 * replaces the cache when no other settings command is waiting, so an older reply never undoes a newer change.
 */
export const useSettingsMutation = <Input>(
  send: (input: Input, cached: SettingsDto | undefined) => Promise<SettingsDto>,
  optimistic?: (settings: SettingsDto, input: Input) => SettingsDto,
) => {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationKey: settingsMutationKey,
    scope: { id: "settings" },
    mutationFn: (input: Input) => send(input, client.getQueryData(settingsQuery.queryKey)),
    onMutate: async (input) => {
      if (optimistic) {
        await client.cancelQueries({ queryKey: settingsQuery.queryKey });
        client.setQueryData(settingsQuery.queryKey, (settings) => settings && optimistic(settings, input));
      }
    },
    onSuccess: (settings) => {
      // This mutation still counts as pending while its onSuccess runs.
      if (client.isMutating({ mutationKey: settingsMutationKey }) <= 1) {
        client.setQueryData(settingsQuery.queryKey, settings);
      }
    },
    onError: () => client.invalidateQueries({ queryKey: settingsQuery.queryKey }),
  });
  return {
    ...mutation,
    message: () => (mutation.error.value ? errorMessage(mutation.error.value) : undefined),
  };
};
