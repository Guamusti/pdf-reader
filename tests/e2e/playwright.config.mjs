// Pruebas de navegador: cd tests/e2e && npm ci && npx playwright test
import { defineConfig, devices } from "@playwright/test";

// PORT cambia el puerto: sirve para probar dos copias del repositorio a la vez
// (con el mismo, una acabaría probando el código de la otra).
const PORT = Number(process.env.PORT || 8791);


export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.mjs$/,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: process.env.CI ? 2 : 3,
  reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
  globalSetup: "./global-setup.mjs",
  webServer: { command: "node server.mjs", port: PORT, env: { PORT: String(PORT) }, reuseExistingServer: !process.env.CI },
  use: {
    baseURL: `http://localhost:${PORT}`,
    browserName: "chromium",
    // El service worker de la app haría él mismo las peticiones a los CDN y no
    // pasarían por las copias locales de las pruebas; solo la prueba de
    // arranque lo activa.
    serviceWorkers: "block",
    // En entornos con Chromium ya instalado en otra ruta.
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  projects: [
    { name: "chromium" },
    // Safari de iPad (WebKit) para lo que más depende del navegador: los
    // documentos HTML en su marco aislado. Se omite si WebKit no está
    // instalado (SKIP_WEBKIT=1).
    ...(process.env.SKIP_WEBKIT
      ? []
      : [{ name: "ipad-safari", testMatch: /html\.spec\.mjs$/, use: { ...devices["iPad Pro 11"], browserName: "webkit", launchOptions: {} } }]),
  ],
});
