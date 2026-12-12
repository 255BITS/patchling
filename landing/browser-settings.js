// Small preferences and the account key can work in memory on privacy-restricted pages.
// OAuth state must survive a redirect. Project saves need their own failure handling.
window.PatchlingSettings = (() => {
  const temporary = new Map();
  const warn = (message = "Browser storage unavailable. Changes to keys and settings last only until reload.") => {
    const notice = document.getElementById("storage-alert");
    if (notice) notice.textContent = message;
  };

  window.addEventListener("storage", event => {
    try { if (event.storageArea && event.storageArea !== window.localStorage) return; }
    catch { return; }
    if (event.key === null) temporary.clear();
    else temporary.delete(event.key);
  });

  return {
    getItem(key) {
      if (temporary.has(key)) return temporary.get(key);
      try { return window.localStorage.getItem(key); }
      catch { warn(); return null; }
    },
    setItem(key, value) {
      try {
        window.localStorage.setItem(key, value);
        temporary.delete(key);
      } catch {
        temporary.set(key, String(value));
        warn();
      }
    },
    removeItem(key) {
      try {
        window.localStorage.removeItem(key);
        temporary.delete(key);
      } catch {
        temporary.set(key, null);
        // A temporary key can mask a previously saved account.
        if (key === "ngpt_key" || key === "pl_key") {
          warn("Signed out in this tab. Browser storage could not be cleared. Remove any saved key in site settings.");
        } else warn();
      }
    },
    isTemporary: key => temporary.has(key),
  };
})();
