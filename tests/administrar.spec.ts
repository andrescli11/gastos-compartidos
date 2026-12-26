import { test, expect } from "@playwright/test";

test("la administración abre la gestión de PIN", async ({ page }) => {
  await page.route("**/api/access/pin/manage", (route) =>
    route.fulfill({ json: { users: [], csrfToken: "a".repeat(43) } }),
  );
  await page.goto("/administrar");
  await expect(page).toHaveURL("/administrar/pines");
  await expect(
    page.getByRole("heading", { name: "Gestionar PIN" }),
  ).toBeVisible();
});

test("los endpoints anteriores no emiten ni canjean enlaces", async ({
  request,
}) => {
  for (const endpoint of ["links", "exchange", "revoke"]) {
    expect(
      (await request.post("/api/access/" + endpoint, { data: {} })).status(),
    ).toBe(410);
  }
});
