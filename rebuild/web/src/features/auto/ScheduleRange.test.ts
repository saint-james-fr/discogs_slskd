import { fireEvent, render, screen } from "@testing-library/vue";
import { defineComponent, ref, type PropType } from "vue";
import { expect, it } from "vitest";

import ScheduleRange from "./ScheduleRange.vue";

const Harness = defineComponent({
  components: { ScheduleRange },
  props: {
    initial: {
      type: Object as PropType<{ start: number; end: number }>,
      required: true,
    },
  },
  setup(props) {
    const value = ref({ ...props.initial });
    return { value };
  },
  template: "<ScheduleRange v-model='value' />",
});

it("starts full, then moves a handle by keyboard", async () => {
  render(Harness, { props: { initial: { start: 0, end: 24 * 60 } } });

  const start = screen.getByRole("slider", { name: "Start time" });
  const end = screen.getByRole("slider", { name: "End time" });
  expect(start.getAttribute("aria-valuenow")).toBe("0");
  expect(end.getAttribute("aria-valuenow")).toBe(String(24 * 60));

  await fireEvent.keyDown(start, { key: "ArrowRight" });

  expect(start.getAttribute("aria-valuenow")).toBe("30");
  expect(end.getAttribute("aria-valuenow")).toBe(String(24 * 60));
});

it("draws an overnight range as two segments", () => {
  const { container } = render(Harness, { props: { initial: { start: 20 * 60, end: 6 * 60 } } });

  expect(container.querySelectorAll(".fill")).toHaveLength(2);
  expect(screen.getByRole("slider", { name: "Start time" }).getAttribute("aria-valuetext")).toBe("20:00");
  expect(screen.getByRole("slider", { name: "End time" }).getAttribute("aria-valuetext")).toBe("06:00");
});
