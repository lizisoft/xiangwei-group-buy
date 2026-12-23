// The public /admin/ entry shares the retired storefront origin.
if (globalThis.window.location.pathname.startsWith("/admin/")) {
  for (const name of ["localStorage", "sessionStorage"]) {
    try {
      const storage = globalThis.window[name];
      for (let index = storage.length - 1; index >= 0; index--) {
        const key = storage.key(index);
        if (key?.startsWith("uniform_web_")) storage.removeItem(key);
      }
    } catch {
      // Browsers may deny storage in isolated contexts.
    }
  }
}
