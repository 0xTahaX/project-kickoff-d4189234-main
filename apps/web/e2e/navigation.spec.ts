import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort("failed"));
});

test("desktop navigation collapses and the Dara logo returns to the dashboard", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/legacy/index.html?preview=1");
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(page.locator(".drawer")).toHaveCSS("width", "280px");

  await page.getByRole("button", { name: "تراکنش‌ها", exact: true }).first().click();
  await expect(page.locator(".topbar-title-text")).toHaveText("تراکنش‌ها");
  await page.locator(".topbar-brand").click();
  await expect(page.locator(".topbar-title-text")).toHaveText("داشبورد");

  await page.getByRole("button", { name: "جمع کردن نوار کناری" }).click();
  await expect(page.locator("body")).toHaveClass(/nav-collapsed/);
  await expect(page.locator(".drawer")).toHaveCSS("width", "76px");
  await expect(page.getByRole("button", { name: "داشبورد", exact: true }).first()).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("tablet navigation opens as an overlay without squeezing the dashboard", async ({ page }) => {
  for (const width of [1024, 768]) {
    await page.setViewportSize({ width, height: 768 });
    await page.goto("/legacy/index.html?preview=1");
    await expect(page.locator(".drawer")).toHaveCSS("transform", /matrix/);
    await expect(page.locator(".mobile-nav")).toBeHidden();
    await page.getByRole("button", { name: "باز کردن منو" }).click();
    await expect(page.locator("body")).toHaveClass(/nav-open/);
    await expect(page.getByRole("button", { name: "اقساط خرید" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("mobile quick navigation and More drawer work at narrow widths", async ({ page }) => {
  for (const width of [430, 390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/legacy/index.html?preview=1");
    await expect(page.locator(".mobile-nav")).toBeVisible();
    await expect(page.getByRole("button", { name: "خانه", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "بیشتر", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "بیشتر", exact: true }).click();
    await expect(page.locator("body")).toHaveClass(/nav-open/);
    await page.keyboard.press("Escape");
    await expect(page.locator("body")).not.toHaveClass(/nav-open/);
    await expect(page.getByRole("button", { name: "باز کردن منو" })).toBeFocused();
    await page.getByRole("button", { name: "بیشتر", exact: true }).click();
    await page.getByRole("button", { name: "گزارش‌ها", exact: true }).click();
    await expect(page.locator(".topbar-title-text")).toHaveText("گزارش‌ها");
    await expect(page.locator("body")).not.toHaveClass(/nav-open/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("removes the oversized journal explanation and redundant brand subtitle", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/legacy/index.html?preview=1");
  await expect(page.locator(".drawer-brand small")).toHaveCount(0);
  await page.getByRole("button", { name: "ژورنال معاملات", exact: true }).click();
  await expect(page.getByText(/PnL تحقق‌یافته شامل/)).toHaveCount(0);
  await expect(page.getByText("ثبت دستی معاملات؛ بدون اتصال معاملاتی یا توصیهٔ سرمایه‌گذاری")).toHaveCount(0);
});

test("profile actions remain available from the compact user menu", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/legacy/index.html?preview=1");
  await page.getByRole("button", { name: "بیشتر", exact: true }).click();
  await page.locator(".profile-menu summary").click();
  await expect(page.locator(".profile-dropdown").getByRole("button", { name: "تم: سیستم" })).toBeVisible();
  await expect(page.locator(".profile-dropdown").getByRole("button", { name: "ورود / ساخت حساب" })).toBeVisible();
});

test("navigation layout fits every requested viewport", async ({ page }) => {
  for (const width of [1440, 1280, 1024, 768, 430, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/legacy/index.html?preview=1");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width <= 720) {
      await expect(page.locator(".mobile-nav")).toBeVisible();
    } else {
      await expect(page.locator(".mobile-nav")).toBeHidden();
    }
  }
});

test("switching between desktop and tablet updates the navigation mode", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/legacy/index.html?preview=1");
  await expect(page.locator("body")).toHaveClass(/nav-open/);

  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(page.locator("body")).not.toHaveClass(/nav-open/);
  await expect(page.locator(".drawer")).toHaveCSS("transform", /matrix/);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator("body")).toHaveClass(/nav-open/);
  await expect(page.locator(".drawer")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
});
