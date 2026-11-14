<script setup lang="ts">
import { computed } from "vue";

import AppIcon from "./AppIcon.vue";

const props = withDefaults(
  defineProps<{
    platform: string;
    /** Open the FAQ by default (wizard finish when the port is still closed). */
    open?: boolean;
  }>(),
  { open: false },
);

const isWindows = computed(() => props.platform === "win32");
const machine = computed(() => (isWindows.value ? "PC" : "Mac"));
</script>

<template>
  <details class="port-faq" :open="open">
    <summary class="port-faq-summary">
      <span>How to open port 50300</span>
      <AppIcon name="chevron-right" class="port-faq-chevron" />
    </summary>
    <div class="port-faq-body">
      <p class="port-faq-lede">Let Soulseek reach you (port 50300)</p>
      <p>
        On Soulseek, other people connect <em>to</em> you. Your router blocks that until you forward
        <strong>TCP 50300</strong><template v-if="isWindows"> and Windows allows it through the firewall</template>.
        Searches stay empty until this is open; everything else still works.
      </p>
      <p class="port-faq-steps-head">
        {{ isWindows ? "Setup steps" : "Router steps (five clicks)" }}
      </p>
      <ol class="port-faq-steps">
        <li v-if="!isWindows">
          <strong>Keep this Mac on one address.</strong> Apple menu → System Settings → Wi‑Fi → Details → set
          <em>Private Wi‑Fi address</em> to <em>Fixed</em>.
        </li>
        <li>
          <strong>Open your router's page.</strong> Usually <code>192.168.1.1</code> or the address on the router sticker.
        </li>
        <li>
          <strong>Reserve an address for this {{ machine }}.</strong>
          <em>DHCP reservation</em> / <em>Static lease</em>, e.g. <code>192.168.1.36</code>.
        </li>
        <li>
          <strong>Forward the port.</strong> <em>Port forwarding</em> / <em>NAT</em> / <em>Virtual server</em>: protocol
          <code>TCP</code>, external <code>50300</code>, internal <code>50300</code>, destination the reserved address.
        </li>
        <li v-if="isWindows">
          <strong>Allow Windows Firewall.</strong> Windows Security → Firewall → Advanced → Inbound Rules → New Rule → Port
          → TCP <code>50300</code> → Allow.
        </li>
        <li>
          <strong>Press Check again.</strong> The test runs from the internet, like another user's client would see.
        </li>
      </ol>
      <p class="port-faq-foot">
        Still closed after two minutes?
        <template v-if="isWindows">
          Confirm Windows Firewall allows inbound TCP <code>50300</code>, that darksoulseek is not blocked, and that this
          PC still uses the reserved address.
        </template>
        <template v-else>
          Check that macOS is not blocking darksoulseek (System Settings → Network → Firewall), and that this Mac still
          uses the reserved address.
        </template>
      </p>
    </div>
  </details>
</template>

<style scoped>
.port-faq {
  margin-top: 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--bg) 40%, var(--panel-2));
}

.port-faq-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  font-size: var(--type-body);
  font-weight: 600;
  line-height: var(--type-body-lh);
  color: var(--fg);
  cursor: pointer;
  list-style: none;
  user-select: none;
}

.port-faq-summary::-webkit-details-marker {
  display: none;
}

.port-faq-chevron {
  flex-shrink: 0;
  color: var(--muted);
  transition: transform 0.15s ease;
}

.port-faq[open] .port-faq-chevron {
  transform: rotate(90deg);
}

.port-faq-body {
  padding: 0 14px 14px;
  font-size: var(--type-body);
  line-height: var(--type-body-lh);
  color: var(--fg-2);
}

.port-faq-body p {
  margin: 0 0 10px;
}

.port-faq-lede {
  font-size: var(--type-title-3);
  font-weight: 600;
  line-height: var(--type-title-3-lh);
  color: var(--fg);
}

.port-faq-steps-head {
  font-weight: 600;
  color: var(--fg);
}

.port-faq-foot {
  margin-bottom: 0 !important;
  font-size: var(--type-body);
  color: var(--muted);
}

.port-faq-steps {
  margin: 8px 0 12px;
  padding-left: 1.25rem;
}

.port-faq-steps li {
  margin: 8px 0;
}

.port-faq-steps li::marker {
  font-weight: 600;
}
</style>