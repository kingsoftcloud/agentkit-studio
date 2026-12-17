/** Navigate via the same sidebar menu in Web and the installed desktop builds. */
export async function openStudioSettings(page, item = /^(全部设置|All settings)/) {
  await page.getByRole('button', { name: /^(设置|Settings)$/ }).first().click();
  await page.getByRole('menuitem', { name: item }).click();
}
