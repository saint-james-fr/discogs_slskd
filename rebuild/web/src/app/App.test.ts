import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import App from "./App.vue";

it("renders the app shell", () => {
  render(App);
  expect(screen.getByRole("main").textContent).toContain("darksoulseek");
});
