/** Entry point that runs ONLY the pane-close probe. */
export async function run() {
  const mod = await import('./paneClose.mjs');
  await mod.run();
}